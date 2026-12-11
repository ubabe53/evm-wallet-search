import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkPagesEligibility } from "../scripts/check_pages_deploy";

const readProjectFile = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("GitHub Pages fixture deployment contract", () => {
  it("keeps publication gated and rebuilds only the static fixture path", () => {
    const workflow = readProjectFile(".github/workflows/deploy.yml");
    const fixtureBuild = workflow.indexOf("run: bun run analytics:build:fixture");
    const exportStep = workflow.indexOf("run: bun run export:dashboard");
    const dashboardBuild = workflow.indexOf("run: bun run dashboard:build");

    expect(workflow).toContain("vars.ENABLE_GITHUB_PAGES == 'true'");
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(workflow).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(workflow).toContain("github.ref == 'refs/heads/main'");
    expect(workflow).toContain("CANDIDATE_SHA: ${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_sha || github.sha }}");
    expect(workflow).toContain("ref: ${{ needs.eligibility.outputs.candidate_sha }}");
    expect(workflow).toContain("if: needs.eligibility.outputs.eligible == 'true'");
    expect(fixtureBuild).toBeGreaterThan(0);
    expect(exportStep).toBeGreaterThan(fixtureBuild);
    expect(dashboardBuild).toBeGreaterThan(exportStep);
    expect(workflow).toContain('--base "/${{ github.event.repository.name }}/"');
    expect(workflow).not.toMatch(/analytics:build:hyperindex|api:dev|ENVIO_API_TOKEN|ETHEREUM_RPC_URL/);
  });

  it("deploys the artifact produced by the completed build job", () => {
    const workflow = readProjectFile(".github/workflows/deploy.yml");
    const buildStart = workflow.indexOf("\n  build:");
    const deployStart = workflow.indexOf("\n  deploy:");
    expect(buildStart).toBeGreaterThan(0);
    expect(deployStart).toBeGreaterThan(buildStart);

    const build = workflow.slice(buildStart, deployStart);
    const deploy = workflow.slice(deployStart);
    expect(build).toContain("uses: actions/upload-pages-artifact");
    expect(build).toContain("PAGES_ARTIFACT_NAME: github-pages-${{ github.run_attempt }}");
    expect(build).toContain("name: ${{ env.PAGES_ARTIFACT_NAME }}");
    expect(build).toContain("artifact_name: ${{ env.PAGES_ARTIFACT_NAME }}");
    expect(deploy).toContain("needs: [eligibility, build]");
    expect(deploy).toContain("run: bun scripts/check_pages_deploy.ts");
    expect(deploy).toContain("if: steps.recheck.outputs.eligible == 'true'");
    expect(deploy).toContain("uses: actions/deploy-pages");
    expect(deploy).toContain("artifact_name: ${{ needs.build.outputs.artifact_name }}");
  });

  it("uses base-relative fixture assets and a compile-time static adapter", () => {
    const html = readProjectFile("index.html");
    const dataSource = readProjectFile("src/data.ts");
    const packageJson = JSON.parse(readProjectFile("package.json")) as {
      scripts: Record<string, string>;
    };

    expect(packageJson.scripts["dashboard:build"]).toContain("VITE_DATA_MODE=static");
    expect(html).toContain('href="%BASE_URL%favicon.svg"');
    for (const file of ["summaries", "timeline", "events", "meta"]) {
      expect(dataSource).toContain(`fetchJson<`);
      expect(dataSource).toContain(`"data/${file}.json"`);
    }
  });
});

const candidate = "a".repeat(40);
const goodRun = {
  head_sha: candidate,
  head_branch: "main",
  event: "push",
  status: "completed",
  conclusion: "success",
};

function api(...responses: unknown[]) {
  const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(responses.shift()), { status: 200 }));
  return { fetcher, options: { apiUrl: "https://api.github.test", repository: "owner/repo", candidateSha: candidate, token: "test-token", fetcher: fetcher as unknown as typeof fetch } };
}

describe("Pages revision eligibility", () => {
  it("accepts current main only after successful push CI for the exact revision", async () => {
    const { fetcher, options } = api({ sha: candidate }, { workflow_runs: [goodRun] });
    expect((await checkPagesEligibility(options)).eligible).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const ciUrl = new URL(fetcher.mock.calls[1][0]);
    expect(ciUrl.pathname).toBe("/repos/owner/repo/actions/workflows/ci.yml/runs");
    expect(Object.fromEntries(ciUrl.searchParams)).toMatchObject({ branch: "main", event: "push", head_sha: candidate });
  });

  it("skips a stale revision without requesting CI", async () => {
    const { fetcher, options } = api({ sha: "b".repeat(40) });
    expect((await checkPagesEligibility(options)).eligible).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["missing", []],
    ["pending", [{ ...goodRun, status: "in_progress", conclusion: null }]],
    ["failed", [{ ...goodRun, conclusion: "failure" }]],
    ["different revision", [{ ...goodRun, head_sha: "b".repeat(40) }]],
    ["pull request", [{ ...goodRun, event: "pull_request" }]],
    ["different branch", [{ ...goodRun, head_branch: "other" }]],
  ])("rejects %s CI", async (_label, runs) => {
    const { options } = api({ sha: candidate }, { workflow_runs: runs });
    expect((await checkPagesEligibility(options)).eligible).toBe(false);
  });

  it("detects main changing between the build and the publication check", async () => {
    const { options } = api({ sha: candidate }, { workflow_runs: [goodRun] }, { sha: "b".repeat(40) });
    expect((await checkPagesEligibility(options)).eligible).toBe(true);
    expect((await checkPagesEligibility(options)).eligible).toBe(false);
  });

  it("fails closed on API errors and invalid responses", async () => {
    const badApi = api({ sha: candidate }, {});
    await expect(checkPagesEligibility(badApi.options)).rejects.toThrow("invalid CI runs");
    const failure = api();
    failure.fetcher.mockResolvedValueOnce(new Response("", { status: 403 }));
    await expect(checkPagesEligibility(failure.options)).rejects.toThrow("403");
    await expect(checkPagesEligibility({ ...failure.options, token: "" })).rejects.toThrow("invalid");
  });
});
