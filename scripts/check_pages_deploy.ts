import { appendFileSync } from "node:fs";

type WorkflowRun = {
  head_sha?: string;
  head_branch?: string;
  event?: string;
  status?: string;
  conclusion?: string | null;
};

type Eligibility = { eligible: boolean; reason: string };

type Options = {
  apiUrl: string;
  repository: string;
  candidateSha: string;
  token: string;
  fetcher?: typeof fetch;
};

/** Check the current main revision and its latest push-triggered CI run. */
export async function checkPagesEligibility(options: Options): Promise<Eligibility> {
  const { apiUrl, repository, candidateSha, token, fetcher = fetch } = options;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[a-f0-9]{40}$/i.test(candidateSha) || !token) {
    throw new Error("Missing or invalid GitHub repository, revision, or token");
  }
  const base = `${apiUrl.replace(/\/$/, "")}/repos/${repository}`;
  const get = async (url: string): Promise<unknown> => {
    const response = await fetcher(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    });
    if (!response.ok) throw new Error(`GitHub API request failed (${response.status})`);
    return response.json();
  };

  const branch = await get(`${base}/commits/main`) as { sha?: string };
  if (typeof branch.sha !== "string") throw new Error("GitHub API returned an invalid main revision");
  if (branch.sha.toLowerCase() !== candidateSha.toLowerCase()) {
    return { eligible: false, reason: "The candidate is no longer the current main revision" };
  }

  const params = new URLSearchParams({ branch: "main", event: "push", head_sha: candidateSha, per_page: "1" });
  const result = await get(`${base}/actions/workflows/ci.yml/runs?${params}`) as { workflow_runs?: WorkflowRun[] };
  if (!Array.isArray(result.workflow_runs)) throw new Error("GitHub API returned invalid CI runs");
  const run = result.workflow_runs[0];
  if (!run || run.head_sha?.toLowerCase() !== candidateSha.toLowerCase() || run.head_branch !== "main" ||
      run.event !== "push" || run.status !== "completed" || run.conclusion !== "success") {
    return { eligible: false, reason: "The latest push CI for this revision has not completed successfully" };
  }
  return { eligible: true, reason: "The current main revision passed push CI" };
}

if (import.meta.main) {
  try {
    const result = await checkPagesEligibility({
      apiUrl: process.env.GITHUB_API_URL ?? "https://api.github.com",
      repository: process.env.GITHUB_REPOSITORY ?? "",
      candidateSha: process.env.CANDIDATE_SHA ?? "",
      token: process.env.GITHUB_TOKEN ?? "",
    });
    if (!process.env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is required");
    appendFileSync(process.env.GITHUB_OUTPUT, `eligible=${result.eligible}\ncandidate_sha=${process.env.CANDIDATE_SHA}\n`);
    console.log(result.reason);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unable to verify Pages deployment");
    process.exitCode = 1;
  }
}
