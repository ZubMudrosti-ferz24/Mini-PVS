#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use keyring::Entry;
use rand::{rngs::OsRng, RngCore};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tiny_http::{Response, Server};
use url::Url;

const SERVICE_NAME: &str = "Mini-PVS";

// Session storage keys are namespaced as `mini_pvs_session_v1:<uid>` by the client.
fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 128 {
        return Err("Invalid secure-storage key.".to_string());
    }
    if !key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':')) {
        return Err("Invalid secure-storage key.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn secure_store_get(key: String) -> Result<Option<String>, String> {
    validate_key(&key)?;
    let entry = Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::validate_key;

    #[test]
    fn accepts_namespaced_session_storage_key() {
        assert!(validate_key("mini_pvs_session_v1:user-123").is_ok());
    }

    #[test]
    fn rejects_empty_or_unsafe_storage_keys() {
        assert!(validate_key("").is_err());
        assert!(validate_key("mini_pvs/session").is_err());
        assert!(validate_key(&"a".repeat(129)).is_err());
    }
}

#[tauri::command]
fn secure_store_set(key: String, value: String) -> Result<(), String> {
    validate_key(&key)?;
    if value.len() > 16_384 {
        return Err("Secure-storage value is too large.".to_string());
    }
    let entry = Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
    entry.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn secure_store_remove(key: String) -> Result<(), String> {
    validate_key(&key)?;
    let entry = Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[derive(Deserialize)]
struct GoogleTokenResponse {
    access_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GoogleAuthTokens {
    access_token: String,
}

fn random_url_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn receive_oauth_code(listener: std::net::TcpListener, expected_state: String) -> Result<String, String> {
    let server = Server::from_listener(listener, None).map_err(|e| e.to_string())?;
    let deadline = std::time::Instant::now() + Duration::from_secs(180);
    loop {
        if std::time::Instant::now() >= deadline {
            return Err("Время ожидания входа Google истекло. Повторите попытку.".into());
        }
        let request = match server.recv_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())? {
            Some(request) => request,
            None => continue,
        };
        if request.method() != &tiny_http::Method::Get {
            let _ = request.respond(Response::from_string("Only GET is supported."));
            continue;
        }
        let callback = Url::parse(&format!("http://localhost{}", request.url()))
            .map_err(|_| "Некорректный ответ OAuth.".to_string())?;
        if callback.path() != "/" {
            let _ = request.respond(Response::from_string("Unknown OAuth callback path."));
            continue;
        }
        let code = callback.query_pairs().find(|(k, _)| k == "code").map(|(_, v)| v.into_owned());
        let state = callback.query_pairs().find(|(k, _)| k == "state").map(|(_, v)| v.into_owned());
        let error = callback.query_pairs().find(|(k, _)| k == "error").map(|(_, v)| v.into_owned());

        let response_text = if error.is_some() {
            "Вход Google отменён. Можно закрыть эту вкладку и вернуться в Mini-PVS."
        } else if code.is_some() && state.as_deref() == Some(expected_state.as_str()) {
            "Вход Google завершён. Вернитесь в Mini-PVS."
        } else {
            "Не удалось подтвердить запрос входа. Вернитесь в Mini-PVS и повторите попытку."
        };
        let content_type = tiny_http::Header::from_bytes("Content-Type", "text/plain; charset=utf-8")
            .expect("valid Content-Type header");
        let response = Response::from_string(response_text).with_header(content_type);
        let _ = request.respond(response);

        if error.is_some() {
            return Err("Вход Google был отменён.".into());
        }
        if state.as_deref() != Some(expected_state.as_str()) {
            continue;
        }
        return code.ok_or_else(|| "Google не вернул код авторизации.".into());
    }
}

fn describe_http_error(error: &reqwest::Error) -> String {
    let category = if error.is_timeout() {
        "тайм-аут соединения"
    } else if error.is_connect() {
        "ошибка подключения или TLS"
    } else if error.is_request() {
        "ошибка формирования запроса"
    } else if error.is_body() {
        "ошибка передачи тела запроса"
    } else if error.is_decode() {
        "ошибка декодирования ответа"
    } else {
        "неизвестная сетевая ошибка"
    };

    let mut details = vec![error.to_string()];
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        let detail = cause.to_string();
        if !details.iter().any(|existing| existing == &detail) {
            details.push(detail);
        }
        source = cause.source();
    }

    format!("{category}. Подробности: {}", details.join(" -> "))
}

fn google_oauth_sign_in_blocking(client_id: String) -> Result<GoogleAuthTokens, String> {
    if !client_id.ends_with(".apps.googleusercontent.com") || client_id.len() > 256 {
        return Err("Не настроен VITE_GOOGLE_DESKTOP_CLIENT_ID. Нужен OAuth-клиент типа Desktop app в Google Cloud.".into());
    }

    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Не удалось открыть локальный OAuth callback: {e}"))?;
    listener.set_nonblocking(false).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let state = random_url_token();
    let verifier = random_url_token();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

    let mut auth_url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
        .map_err(|e| e.to_string())?;
    auth_url.query_pairs_mut()
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("access_type", "online")
        .append_pair("prompt", "select_account");

    open::that_detached(auth_url.as_str())
        .map_err(|e| format!("Не удалось открыть браузер по умолчанию: {e}"))?;

    let code = receive_oauth_code(listener, state)?;
    let client = Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    // Google currently requires the Desktop OAuth client's generated secret
    // during code exchange. Desktop clients are public clients: this value is
    // embedded in the app and is not treated as a confidential server secret.
    // PKCE remains enabled to protect each authorization-code exchange.
    let client_secret = option_env!("GOOGLE_DESKTOP_CLIENT_SECRET")
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "Не задан GOOGLE_DESKTOP_CLIENT_SECRET для сборки Windows. Добавьте секрет в GitHub Actions.".to_string())?;

    let response = client.post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret),
            ("code", code.as_str()),
            ("code_verifier", verifier.as_str()),
            ("grant_type", "authorization_code"),
            ("redirect_uri", redirect_uri.as_str()),
        ])
        .send()
        .map_err(|e| format!("Не удалось обменять OAuth-код Google: {}", describe_http_error(&e)))?;

    let status = response.status();
    let payload: GoogleTokenResponse = response.json().map_err(|e| format!("Некорректный ответ Google OAuth: {e}"))?;
    if !status.is_success() {
        return Err(payload.error_description.or(payload.error).unwrap_or_else(|| "Google OAuth завершился ошибкой.".into()));
    }
    let access_token = payload.access_token.filter(|token| !token.trim().is_empty())
        .ok_or_else(|| "Google не вернул Access Token.".to_string())?;
    Ok(GoogleAuthTokens { access_token })
}

#[tauri::command]
async fn google_oauth_sign_in(client_id: String) -> Result<GoogleAuthTokens, String> {
    tauri::async_runtime::spawn_blocking(move || google_oauth_sign_in_blocking(client_id))
        .await
        .map_err(|e| e.to_string())?
}


#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FirebaseHttpRequest {
    url: String,
    method: String,
    headers: std::collections::HashMap<String, String>,
    body: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FirebaseHttpResponse {
    status: u16,
    headers: std::collections::HashMap<String, String>,
    body: String,
}

fn firebase_http_request_blocking(request: FirebaseHttpRequest) -> Result<FirebaseHttpResponse, String> {
    let url = Url::parse(&request.url).map_err(|_| "Некорректный адрес Firebase.".to_string())?;
    let host = url.host_str().unwrap_or_default();
    let allowed_host = matches!(host, "identitytoolkit.googleapis.com" | "securetoken.googleapis.com");
    if url.scheme() != "https" || !allowed_host || !url.path().starts_with("/v1/") || !url.username().is_empty() || url.password().is_some() {
        return Err("Запрос заблокирован: разрешены только HTTPS API Firebase Authentication.".into());
    }
    if !request.method.eq_ignore_ascii_case("POST") {
        return Err("Для Firebase Authentication разрешён только POST.".into());
    }
    if request.body.as_ref().is_some_and(|body| body.len() > 1_048_576) {
        return Err("Тело запроса Firebase слишком большое.".into());
    }

    let client = Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(35))
        .build()
        .map_err(|error| format!("Не удалось подготовить сетевой клиент Firebase: {}", describe_http_error(&error)))?;

    let mut builder = client.post(url);
    for (name, value) in request.headers {
        if matches!(name.to_ascii_lowercase().as_str(), "host" | "content-length" | "origin" | "referer" | "cookie") {
            continue;
        }
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| "Firebase передал некорректный HTTP-заголовок.".to_string())?;
        let header_value = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|_| "Firebase передал некорректное значение HTTP-заголовка.".to_string())?;
        builder = builder.header(header_name, header_value);
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let response = builder.send()
        .map_err(|error| format!("Системный сетевой запрос Firebase не выполнен: {}", describe_http_error(&error)))?;
    let status = response.status().as_u16();
    let mut headers = std::collections::HashMap::new();
    for name in ["content-type", "retry-after"] {
        if let Some(value) = response.headers().get(name).and_then(|value| value.to_str().ok()) {
            headers.insert(name.to_string(), value.to_string());
        }
    }
    let body = response.text()
        .map_err(|error| format!("Не удалось прочитать ответ Firebase: {}", describe_http_error(&error)))?;
    Ok(FirebaseHttpResponse { status, headers, body })
}

#[tauri::command]
async fn firebase_http_request(request: FirebaseHttpRequest) -> Result<FirebaseHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || firebase_http_request_blocking(request))
        .await
        .map_err(|error| error.to_string())?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            secure_store_get,
            secure_store_set,
            secure_store_remove,
            google_oauth_sign_in,
            firebase_http_request
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mini-PVS");
}
