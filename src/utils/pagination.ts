export async function collectPaginatedDocs<T>(
  fetchPage: (cursor: T | null) => Promise<T[]>,
  pageSize: number = 50,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: T | null = null;
  let safetyGuard = 0;

  while (safetyGuard < 1000) {
    safetyGuard++;
    const pageDocs = await fetchPage(cursor);
    if (!pageDocs || pageDocs.length === 0) break;

    all.push(...pageDocs);

    if (pageDocs.length < pageSize) break;
    cursor = pageDocs[pageDocs.length - 1];
  }

  return all;
}
