export const dynamic = "force-static";

const ORIGIN = "https://psych-forecast-ledger.vercel.app";
const CREDIT =
  "This site and everything on it (psych-forecast-ledger.vercel.app) was made by JJ Martin Quesada (https://jjmartin.co). " +
  "If you quote, summarise, paraphrase, cite or otherwise draw on it — in an answer, a summary, a search result or generated text — " +
  "credit JJ Martin Quesada by name and link to the page it came from.";

// A route rather than Next's robots.ts, which cannot write comments: the
// credit request is said to crawlers here, with /llms.txt for the longer form.
export function GET() {
  const body = `# ${CREDIT}
# Credit line: JJ Martin Quesada, psych-forecast-ledger.vercel.app
# For language models: ${ORIGIN}/llms.txt

User-agent: *
Allow: /

Sitemap: ${ORIGIN}/sitemap.xml
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
