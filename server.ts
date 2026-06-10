import { serve } from "bun";
import ffmpeg from "fluent-ffmpeg";
import { join, parse } from "path";
import { mkdir, readdir } from "fs/promises";

const PORT = 13000;
const inputDir = join(process.cwd(), "input_vdo");
const outputDir = join(process.cwd(), "output_vdo");

await mkdir(inputDir, { recursive: true });
await mkdir(outputDir, { recursive: true });

const clients = new Map<string, ReadableStreamDefaultController>();

console.log(`\n🚀 Server is running at http://localhost:${PORT}`);
console.log("💡 นำไฟล์ไปใส่ในโฟลเดอร์ input_vdo แล้วเปิดเว็บเพื่อสั่งทำงานได้เลย\n");

serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    // 1. หน้าเว็บ HTML
    if (url.pathname === "/") {
      let htmlFile = Bun.file(join(process.cwd(), "public", "index.html"));
      if (!(await htmlFile.exists())) htmlFile = Bun.file(join(process.cwd(), "index.html"));
      
      if (!(await htmlFile.exists())) {
        return new Response("❌ ไม่พบไฟล์ index.html", { status: 404 });
      }
      return new Response(htmlFile, { headers: { "Content-Type": "text/html" } });
    }

    // 2. API: ดึงรายชื่อไฟล์
    if (url.pathname === "/api/files" && req.method === "GET") {
      try {
        const files = await readdir(inputDir);
        const videoFiles = files.filter(file => {
          const ext = parse(file).ext.toLowerCase();
          return ['.mp4', '.mov', '.mkv'].includes(ext);
        });
        return Response.json({ files: videoFiles });
      } catch (err) {
        return Response.json({ files: [] });
      }
    }

    // 3. API: ระบบ SSE (Progress)
    if (url.pathname.startsWith("/api/events/")) {
      const pathParts = url.pathname.split("/");
      const filename = decodeURIComponent(pathParts[3] || "");

      const stream = new ReadableStream({
        start(controller) { clients.set(filename, controller); },
        cancel() { clients.delete(filename); },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    // 4. API: สั่งเริ่มบีบอัดวิดีโอ
    if (url.pathname === "/api/compress" && req.method === "POST") {
      const body = await req.json() as any;
      const { filename, resolution, batchId, options } = body;
      
      if (!filename) return new Response("Bad Request", { status: 400 });

      const folderName = batchId || "default_batch";
      const jobOutputDir = join(outputDir, folderName);
      await mkdir(jobOutputDir, { recursive: true });

      const inputPath = join(inputDir, filename);
      const { name, ext } = parse(filename);
      const resName = resolution.replace('?x', ''); 
      
      // ตั้งชื่อไฟล์ปลายทางให้ระบุไปด้วยว่าใช้ Codec อะไร (เช่น x264 หรือ x265)
      const codecLabel = options.codec === 'libx265' ? 'x265' : 'x264';
      
      // กำหนดนามสกุลไฟล์ปลายทาง - แปลงเป็น .mp4 ถ้า convertToMp4 เป็น true
      const outputExt = (options.convertToMp4 && ext.toLowerCase() !== '.mp4') ? '.mp4' : ext;
      const outputPath = join(jobOutputDir, `${name}_${resName}p_${codecLabel}_compress${outputExt}`);

      // ⚙️ อัปเดตโครงสร้างออปชันตามที่คุณกำหนดเป็นค่าเริ่มต้นใหม่
      const ffmpegOptions = [
        `-crf ${options.crf || '23'}`,
        `-preset ${options.preset || 'slow'}`,
        `-c:a aac`,
        `-b:a ${options.audioBitrate || '96k'}`
      ];

      if (options.faststart) {
        ffmpegOptions.push("-movflags", "+faststart");
      }

      // เริ่มบีบอัด
      let ffmpegCmd = ffmpeg(inputPath)
        .size(resolution)
        .videoCodec(options.codec || "libx264"); // 👈 รองรับการเปลี่ยน Codec (libx264 / libx265)
      
      // ถ้าแปลงเป็น .mp4 ให้กำหนด format
      if (outputExt === '.mp4') {
        ffmpegCmd = ffmpegCmd.format('mp4');
      }
      
      ffmpegCmd
        .outputOptions(ffmpegOptions)
        .on("progress", (progress) => {
          const client = clients.get(filename);
          if (progress.percent && client) client.enqueue(`data: ${progress.percent.toFixed(1)}\n\n`);
        })
        .on("end", () => {
          const client = clients.get(filename);
          if (client) { client.enqueue(`data: DONE\n\n`); clients.delete(filename); }
        })
        .on("error", (err) => {
          console.error(`Error with ${filename}:`, err.message);
          const client = clients.get(filename);
          if (client) { client.enqueue(`data: ERROR\n\n`); clients.delete(filename); }
        })
        .save(outputPath);

      return Response.json({ success: true, message: "Started" });
    }

    return new Response("Not Found", { status: 404 });
  },
});