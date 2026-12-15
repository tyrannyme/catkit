/**
 * Whether Eve answers its info endpoint. Only the status matters, so the body is
 * cancelled: Chromium keeps an unread body's 2 MB transfer buffer until the page
 * reloads, and a poll every few seconds filled gigabytes of shared memory.
 */
export async function eveAnswers(
  origin: string,
  token: string,
  request: typeof fetch = fetch,
): Promise<boolean> {
  const response = await request(`${origin}/eve/v1/info`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await response.body?.cancel();
  return response.ok;
}
