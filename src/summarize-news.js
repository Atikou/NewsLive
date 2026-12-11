import { loadSettings } from "./config.js";
import { runNewsSummary } from "./news-summary.js";

const date = process.argv.find((arg) => arg.startsWith("--date="))?.slice(7);

try {
  const result = await runNewsSummary(await loadSettings(), { date, force: process.argv.includes("--force") });
  if (!result.report) throw new Error(`未生成新闻总结 (${result.status})`);
  const { start, end, total, selected, bodiesRead, discarded, duplicates, topics, entries, usage } = result.report;
  console.log(JSON.stringify({ start, end, total, selected, bodiesRead, discarded, duplicates,
    topics: topics.length, headlineOnly: entries.length, usage }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
