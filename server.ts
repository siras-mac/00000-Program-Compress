import { serve } from "bun";
import ffmpeg from "fluent-ffmpeg";
import { isAbsolute, join, parse, relative, resolve, sep } from "path";
import { mkdir, readdir, realpath, stat } from "fs/promises";
import { randomUUID } from "crypto";

const PORT = 13000;
const inputDir = join(process.cwd(), "input_vdo");
const outputDir = join(process.cwd(), "output_vdo");
const videoExtensions = new Set([".mp4", ".mov", ".mkv"]);

type JobStatus = "running" | "completed" | "failed";

interface JobState {
  status: JobStatus;
  progress: number;
  message: string;
  outputPath?: string;
}

await mkdir(inputDir, { recursive: true });
await mkdir(outputDir, { recursive: true });

const clients = new Map<string, ReadableStreamDefaultController>();
const jobs = new Map<string, JobState>();

function updateJob(jobId: string, patch: Partial<JobState>) {
  const existing = jobs.get(jobId);
  if (!existing) return;
  jobs.set(jobId, { ...existing, ...patch });
}

function sendSseEvent(controller: ReadableStreamDefaultController, data: string) {
  controller.enqueue(`data: ${data}\n\n`);
}

function isPathInside(root: string, target: string) {
  const pathFromRoot = relative(root, target);
  return pathFromRoot !== "" &&
    pathFromRoot !== ".." &&
    !pathFromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromRoot);
}

async function findVideoFiles(directory: string, relativeDirectory = ""): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const nestedFiles = await findVideoFiles(join(directory, entry.name), relativePath);
      for (const file of nestedFiles) {
        files.push(file);
      }
    } else if (entry.isFile() && videoExtensions.has(parse(entry.name).ext.toLowerCase())) {
      files.push(relativePath);
    }
  }

  return files;
}

console.log(`\n🚀 Server is running at http://localhost:${PORT}`);
console.log("💡 นำไฟล์ไปใส่ในโฟลเดอร์ input_vdo แล้วเปิดเว็บเพื่อสั่งทำงานได้เลย\n");

serve({
  port: PORT,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/") {
      let htmlFile = Bun.file(join(process.cwd(), "public", "index.html"));
      if (!(await htmlFile.exists())) htmlFile = Bun.file(join(process.cwd(), "index.html"));

      if (!(await htmlFile.exists())) {
        return new Response("❌ ไม่พบไฟล์ index.html", { status: 404 });
      }
      return new Response(htmlFile, { headers: { "Content-Type": "text/html" } });
    }

    if (url.pathname === "/api/files" && req.method === "GET") {
      try {
        return Response.json({ files: await findVideoFiles(inputDir) });
      } catch (err) {
        console.error("Failed to scan input_vdo:", err);
        return Response.json({ message: "ไม่สามารถสแกนโฟลเดอร์ input_vdo ได้" }, { status: 500 });
      }
    }

    if (url.pathname.startsWith("/api/events/")) {
      const pathParts = url.pathname.split("/");
      const filename = decodeURIComponent(pathParts[3] || "");

      const stream = new ReadableStream({
        start(controller) {
          clients.set(filename, controller);
        },
        cancel() {
          clients.delete(filename);
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    if (url.pathname.startsWith("/api/status/")) {
      const pathParts = url.pathname.split("/");
      const jobId = decodeURIComponent(pathParts[3] || "");

      if (!jobId) {
        return Response.json({ status: "not_found" }, { status: 404 });
      }

      const job = jobs.get(jobId);
      if (!job) {
        return Response.json({ status: "not_found" }, { status: 404 });
      }

      return Response.json({ jobId, ...job });
    }

    if (url.pathname === "/api/compress" && req.method === "POST") {
      const body = (await req.json()) as any;
      const { filename, resolution, batchId, options } = body;

      if (typeof filename !== "string" || !filename) {
        return new Response("Bad Request", { status: 400 });
      }

      if (batchId !== undefined && batchId !== null && typeof batchId !== "string") {
        return new Response("Invalid batchId", { status: 400 });
      }
      const folderName = batchId || "default_batch";
      const jobOutputDir = resolve(outputDir, folderName);
      if (!isPathInside(outputDir, jobOutputDir)) {
        return new Response("Invalid batchId", { status: 400 });
      }

      const inputPath = resolve(inputDir, filename);
      if (isAbsolute(filename) || !isPathInside(inputDir, inputPath)) {
        return new Response("Invalid filename", { status: 400 });
      }

      let actualInputPath: string;
      try {
        actualInputPath = await realpath(inputPath);
        const inputRootRealPath = await realpath(inputDir);
        if (!isPathInside(inputRootRealPath, actualInputPath) || !(await stat(actualInputPath)).isFile()) {
          return new Response("Invalid filename", { status: 400 });
        }
      } catch {
        return new Response("Input file not found", { status: 404 });
      }

      const relativeInputPath = relative(inputDir, inputPath);
      const { dir, name, ext } = parse(relativeInputPath);
      const outputExt = ext.toLowerCase() === ".mp4" ? ext : ".mp4";
      const outputRelativePath = join(dir, `${name}${outputExt}`);
      const outputPath = join(jobOutputDir, outputRelativePath);
      await mkdir(parse(outputPath).dir, { recursive: true });
      const jobId = randomUUID();

      jobs.set(jobId, {
        status: "running",
        progress: 0,
        message: "เริ่มบีบอัด...",
        outputPath,
      });

      const ffmpegOptions = [
        `-crf ${options.crf || "23"}`,
        `-preset ${options.preset || "slow"}`,
        `-c:a aac`,
        `-b:a ${options.audioBitrate || "96k"}`,
      ];

      if (options.faststart) {
        ffmpegOptions.push("-movflags", "+faststart");
      }

      const ffmpegCmd = ffmpeg(actualInputPath)
        .size(resolution)
        .videoCodec(options.codec || "libx264");

      ffmpegCmd.format("mp4");

      void new Promise<void>((resolve, reject) => {
        ffmpegCmd
          .outputOptions(ffmpegOptions)
          .on("progress", (progress) => {
            const percent = typeof progress.percent === "number" ? progress.percent : 0;
            updateJob(jobId, {
              progress: percent,
              message: `กำลังบีบอัด ${percent.toFixed(1)}%`,
            });

            const client = clients.get(filename);
            if (percent > 0 && client) {
              sendSseEvent(client, percent.toFixed(1));
            }
          })
          .on("end", () => {
            updateJob(jobId, {
              status: "completed",
              progress: 100,
              message: "บีบอัดเสร็จสมบูรณ์",
              outputPath,
            });
            const client = clients.get(filename);
            if (client) {
              sendSseEvent(client, "DONE");
              clients.delete(filename);
            }
            resolve();
          })
          .on("error", (err) => {
            console.error(`Error with ${filename}:`, err.message);
            updateJob(jobId, {
              status: "failed",
              progress: 0,
              message: err.message,
            });
            const client = clients.get(filename);
            if (client) {
              sendSseEvent(client, "ERROR");
              clients.delete(filename);
            }
            reject(err);
          })
          .save(outputPath);
      });

      return Response.json({ success: true, jobId, message: "Started" });
    }

    if (url.pathname === "/api/open-folder" && req.method === "GET") {
      const batchId = url.searchParams.get("batchId") || "";
      const targetFolder = batchId ? resolve(outputDir, batchId) : outputDir;
      if (batchId && !isPathInside(outputDir, targetFolder)) {
        return Response.json({ success: false, message: "Invalid batchId" }, { status: 400 });
      }

      try {
        const command = process.platform === "win32" ? "explorer" : process.platform === "darwin" ? "open" : "xdg-open";
        Bun.spawn({
          cmd: [command, targetFolder],
          stdout: "ignore",
          stderr: "ignore",
          stdin: "ignore",
        });

        return Response.json({ success: true, folder: targetFolder });
      } catch (err) {
        console.error("Failed to open output folder:", err);
        const message = err instanceof Error ? err.message : String(err);
        return new Response(JSON.stringify({ success: false, message }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    return new Response("Not Found", { status: 404 });
  },
});