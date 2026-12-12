import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listJobs, makeHandler } from "../src/server.ts";

let dir: string;
let get: (path: string) => Promise<Response>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cnc-files-"));
  await writeFile(join(dir, "old.nc"), "(first)\nG0 X0 Y0 Z0\nG1 X5 Z-1 F100\n");
  await writeFile(join(dir, "new job.gcode"), "G0 X0 Y0 Z0\nG1 X5 Y5 Z-1 F100\n");
  await writeFile(join(dir, "notes.txt"), "secret");
  await writeFile(join(dir, ".hidden.nc"), "G0 X0");
  await mkdir(join(dir, "sub.nc"));
  await utimes(join(dir, "old.nc"), new Date("2026-01-01"), new Date("2026-01-01"));
  const handler = makeHandler(dir);
  get = (path) => handler(new Request(`http://x${path}`));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("listing", () => {
  test("only job files, newest first", async () => {
    expect((await listJobs(dir)).map((e) => e.name)).toEqual(["new job.gcode", "old.nc"]);
  });

  test("a missing folder lists nothing", async () => {
    expect(await listJobs(join(dir, "nope"))).toEqual([]);
  });

  test("the page names each file, links its download and preview, and shows its notes", async () => {
    const html = await (await get("/")).text();
    expect(html).toContain("new job.gcode");
    expect(html).toContain('href="f/new%20job.gcode"');
    expect(html).toContain('src="p/old.nc.svg"');
    expect(html).toContain("<li>first</li>");
    expect(html).not.toContain("notes.txt");
  });

  test("each card has its download button right under the preview", async () => {
    const html = await (await get("/")).text();
    const card = html.slice(html.indexOf("<article>"), html.indexOf("</article>"));
    const img = card.indexOf('<img src="p/');
    const dl = card.indexOf('class="button download"');
    expect(img).toBeGreaterThan(0);
    expect(dl).toBeGreaterThan(img);
    expect(dl).toBeLessThan(card.indexOf("<h2>"));
  });

  test("without a login configured there is no log-out button", async () => {
    expect(await (await get("/")).text()).not.toContain("Log out");
  });
});

describe("files", () => {
  test("download is an attachment with the file's bytes", async () => {
    const r = await get("/f/new%20job.gcode");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toContain("new%20job.gcode");
    expect(await r.text()).toContain("G1 X5 Y5");
  });

  test("preview is svg", async () => {
    const r = await get("/p/old.nc.svg");
    expect(r.headers.get("content-type")).toBe("image/svg+xml");
    expect(await r.text()).toStartWith("<svg");
  });

  test.each([
    "/f/notes.txt", "/f/.hidden.nc", "/f/sub.nc", "/f/..%2F..%2Fetc%2Fpasswd", "/f/%E0%A4%A", "/p/notes.txt.svg", "/nope",
  ])("%s is not served", async (path) => {
    expect((await get(path)).status).toBe(404);
  });

  test("writes are refused", async () => {
    const r = await makeHandler(dir)(new Request("http://x/f/old.nc", { method: "PUT", body: "x" }));
    expect(r.status).toBe(405);
  });
});

describe("shutdown", () => {
  // In the container bun is PID 1, which ignores SIGTERM unless the server
  // handles it; Docker would then SIGKILL it after 10 s.
  test("SIGTERM stops the server within 2 s, exit code 0", async () => {
    const proc = Bun.spawn(["bun", "run", "src/server.ts"], {
      env: { ...process.env, PORT: "0", FILES_DIR: dir },
      stdout: "pipe",
    });
    const reader = proc.stdout.getReader();
    let buf = "";
    while (!/listening on \S+:(\d+)/.test(buf)) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`server did not start: ${buf}`);
      buf += new TextDecoder().decode(value);
    }
    const port = /listening on \S+:(\d+)/.exec(buf)![1];
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
    const t0 = performance.now();
    proc.kill("SIGTERM");
    const code = await proc.exited;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(code).toBe(0);
  }, 20_000);
});
