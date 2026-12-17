// Subprocess CLI tests must never reach GitHub, even with real credentials in
// the parent environment. Unexpected requests fail instead of using the network.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

globalThis.fetch = async (url, options) => {
  const pathname = new URL(url).pathname;
  const method = options?.method ?? "GET";
  if (method === "POST" && pathname === "/graphql") {
    if (JSON.parse(options.body).query.includes("viewerDidAuthor")) {
      const file = process.env.TEST_RELEASE_COMMENT_FILE;
      const marker = "<!-- versionary-release-outcome -->";
      const nodes = [{ id: "IC_other", body: marker, viewerDidAuthor: false }];
      if (file && existsSync(file)) {
        const [comment] = readFileSync(file, "utf8").trim().split("\n");
        nodes.push({
          id: "IC_own",
          body: JSON.parse(comment).body,
          viewerDidAuthor: true,
        });
      }
      return Response.json({
        data: {
          node: {
            comments: {
              nodes,
              pageInfo: { hasPreviousPage: false, startCursor: null },
            },
          },
        },
      });
    }
    return Response.json({ data: { repository: {} } });
  }
  if (method === "GET" && pathname.includes("/releases/tags/")) {
    return Response.json({ message: "Not Found" }, { status: 404 });
  }
  if (method === "POST" && pathname.endsWith("/releases")) {
    const { tag_name } = JSON.parse(options.body);
    return Response.json({
      html_url: `https://example.test/releases/${tag_name}`,
    });
  }
  if (method === "GET" && pathname.includes("/commits/")) {
    const sha = process.env.TEST_MERGED_RELEASE_SHA;
    if (!sha || !pathname.endsWith(`/commits/${sha}/pulls`)) {
      return Response.json([]);
    }
    return Response.json([
      {
        number: 42,
        node_id: "PR_42",
        merged_at: "2026-01-01T12:00:00Z",
        merge_commit_sha: sha,
        base: { ref: "main" },
        head: {
          ref: process.env.TEST_RELEASE_BRANCH,
          repo: { full_name: "test/repository" },
        },
      },
    ]);
  }
  if (method === "GET" && pathname.endsWith("/pulls")) {
    return Response.json([]);
  }
  if (method === "POST" && pathname.endsWith("/pulls")) {
    return Response.json({
      id: 1,
      number: 1,
      state: "open",
      html_url: "https://example.test/pull/1",
    });
  }
  if (method === "POST" && pathname.endsWith("/labels")) {
    return Response.json([]);
  }
  if (method === "POST" && pathname.endsWith("/issues/42/comments")) {
    appendFileSync(process.env.TEST_RELEASE_COMMENT_FILE, `${options.body}\n`);
    return Response.json({});
  }
  throw new Error(`Unexpected GitHub request: ${method} ${url}`);
};
