/** What @cloudflare/containers answers when the container itself, not the page in it, failed. */
const LOST = /^(Container suddenly disconnected|Failed to start container|Error proxying request to container|There is no Container instance)/;

/**
 * Ask again when a container was stopped mid-request (a deploy replaces them) or could not start.
 * Only for requests that are safe to repeat. The page's own errors are passed on as they are.
 */
export async function askAgain(ask: () => Promise<Response>, waits: number[] = [1000, 4000]): Promise<Response> {
  for (const wait of waits) {
    const res = await ask();
    if (res.status !== 500 && res.status !== 503) return res;
    const text = await res.clone().text();
    if (!LOST.test(text)) return res;
    console.warn("container lost, asking again:", text.slice(0, 200));
    await new Promise((r) => setTimeout(r, wait));
  }
  const last = await ask();
  if ((last.status === 500 || last.status === 503) && LOST.test(await last.clone().text())) {
    return new Response("The renderer is starting. Reload the page in a few seconds.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "5", "cache-control": "no-store" },
    });
  }
  return last;
}
