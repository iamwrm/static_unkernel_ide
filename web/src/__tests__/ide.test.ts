import { describe, expect, it, vi } from "vitest";
import { WorkspaceFS } from "../runtime/workspace-fs";
import { ModuleImagesFs, resolveProxiedUrl } from "../runtime/module-manager";
import {
  GitHubSyncEngine,
  base64ToBytes,
  buildGitHubApiUrl,
  bytesToBase64,
  shouldIgnorePath,
} from "../sync/github-sync";

describe("WorkspaceFS", () => {
  it("seeds starter files and supports CRUD + tree listing", async () => {
    const ws = new WorkspaceFS();
    await ws.init();

    expect(ws.exists("main.c")).toBe(true);
    expect(ws.exists("Main.lean")).toBe(true);
    expect(ws.readFileText("main.c")).toContain("Hello from Static Unkernel IDE");

    await ws.writeFile("src/helper.c", "int add(int a, int b) { return a + b; }\n");
    expect(ws.exists("src/helper.c")).toBe(true);

    const tree = ws.listTree();
    expect(tree[0].type).toBe("dir");
    expect(tree[0].name).toBe("src");

    await ws.deletePath("src/helper.c");
    expect(ws.exists("src/helper.c")).toBe(false);
    ws.dispose();
  });
});

describe("ModuleImagesFs & Proxy URL Resolution", () => {
  it("serves registered .img blobs over 9p Fs interface with offset reads", async () => {
    const imgFs = new ModuleImagesFs();
    const payload = new Uint8Array([10, 20, 30, 40, 50, 60]);
    imgFs.register("gcc.img", new Blob([payload]));

    expect(imgFs.getattr("/").type).toBe("dir");
    expect(imgFs.readdir("/")).toEqual([{ name: "gcc.img", type: "file" }]);
    expect(imgFs.getattr("/gcc.img").size).toBe(6);

    const fh = imgFs.open("/gcc.img");
    const slice = await fh.read(2, 3);
    expect(Array.from(slice)).toEqual([30, 40, 50]);
  });

  it("rewrites URLs cleanly with various proxy formats", () => {
    const target = "https://github.com/iamwrm/static_unkernel_ide/releases/download/images-latest/gcc.img";
    expect(resolveProxiedUrl(target, "")).toBe(target);
    expect(resolveProxiedUrl(target, "https://proxy.example.dev/?url=")).toBe(
      `https://proxy.example.dev/?url=${encodeURIComponent(target)}`
    );
    expect(resolveProxiedUrl(target, "https://proxy.example.dev/?target={url}")).toBe(
      `https://proxy.example.dev/?target=${encodeURIComponent(target)}`
    );
    expect(resolveProxiedUrl(target, "https://proxy.example.dev")).toBe(
      `https://proxy.example.dev/?url=${encodeURIComponent(target)}`
    );
  });
});

describe("GitHubSyncEngine", () => {
  it("filters build artifacts with default ignore rules", () => {
    expect(shouldIgnorePath("main.c")).toBe(false);
    expect(shouldIgnorePath("Main.lean")).toBe(false);
    expect(shouldIgnorePath("a.out")).toBe(true);
    expect(shouldIgnorePath("build/foo.o")).toBe(true);
    expect(shouldIgnorePath(".lake/build/Main.olean")).toBe(true);
    expect(shouldIgnorePath("custom.tmp", ["*.tmp"])).toBe(true);
  });

  it("round-trips binary bytes via base64", () => {
    const raw = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const b64 = bytesToBase64(raw);
    expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(raw));
  });

  it("builds GitHub API URLs with and without proxy", () => {
    expect(buildGitHubApiUrl("/repos/a/b/git/ref/heads/main", "")).toBe(
      "https://api.github.com/repos/a/b/git/ref/heads/main"
    );
    expect(
      buildGitHubApiUrl("/repos/a/b/git/ref/heads/main", "https://my-proxy.workers.dev")
    ).toBe("https://my-proxy.workers.dev/repos/a/b/git/ref/heads/main");
  });

  it("performs atomic Git Data API commit and detects remote conflicts", async () => {
    const ws = new WorkspaceFS();
    await ws.init();
    const sync = new GitHubSyncEngine(ws);
    await sync.init();
    await sync.updateConfig({
      ownerRepo: "iamwrm/demo",
      branch: "main",
      pat: "github_pat_test",
    });

    const calls: string[] = [];
    let currentRemoteSha = "aaa111";

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || "GET";
      calls.push(`${method} ${url}`);

      if (method === "GET" && url.includes("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: currentRemoteSha } }), { status: 200 });
      }
      if (method === "GET" && url.includes("/git/commits/")) {
        return new Response(JSON.stringify({ tree: { sha: "tree000" } }), { status: 200 });
      }
      if (method === "POST" && url.includes("/git/blobs")) {
        return new Response(JSON.stringify({ sha: "blob999" }), { status: 201 });
      }
      if (method === "POST" && url.includes("/git/trees")) {
        return new Response(JSON.stringify({ sha: "newtree111" }), { status: 201 });
      }
      if (method === "POST" && url.includes("/git/commits")) {
        return new Response(JSON.stringify({ sha: "commit222" }), { status: 201 });
      }
      if (method === "PATCH" && url.includes("/git/refs/heads/main")) {
        currentRemoteSha = "commit222";
        return new Response(JSON.stringify({ object: { sha: "commit222" } }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", mockFetch);

    try {
      const res1 = await sync.syncNow();
      expect(res1.committed).toBe(true);
      expect(res1.sha).toBe("commit222");
      expect(calls.some((c) => c.startsWith("POST ") && c.includes("/git/blobs"))).toBe(true);
      expect(calls.some((c) => c.startsWith("PATCH ") && c.includes("/git/refs/heads/main"))).toBe(
        true
      );

      // Simulate someone else pushing to remote
      currentRemoteSha = "remote999";
      await ws.writeFile("main.c", "int main() { return 1; }\n");
      const res2 = await sync.syncNow();
      expect(res2.committed).toBe(false);
      expect(sync.getStatus().kind).toBe("conflict");
      expect(sync.getStatus().conflict?.remoteSha).toBe("remote999");
    } finally {
      vi.unstubAllGlobals();
      sync.dispose();
      ws.dispose();
    }
  });
});
