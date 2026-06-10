import ffmpeg from 'fluent-ffmpeg';
import { readdir, mkdir } from 'fs/promises';
import { join, parse } from 'path';

// กำหนดที่อยู่โฟลเดอร์ (อิงจากตำแหน่งไฟล์โปรเจกต์)
const inputDir = join(import.meta.dirname, 'input_vdo');
const outputDir = join(import.meta.dirname, 'output_vdo'); // ผมเพิ่มโฟลเดอร์ output แยกให้ เพื่อป้องกันความสับสนของไฟล์ครับ

// ฟังก์ชันหลักสำหรับบีบอัดวิดีโอ 1 ไฟล์ (ห่อด้วย Promise เพื่อให้เรารอจนกว่าจะเสร็จ)
async function compressVideo(inputFile: string, outputFile: string, fileName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    console.log(`\n🎬 กำลังเริ่มบีบอัดไฟล์: ${fileName}`);

    ffmpeg(inputFile)
      .size('?x720')
      .videoCodec('libx264')
      .outputOptions([
        '-crf 28',
        '-preset fast',
        '-c:a aac',
        '-b:a 128k'
      ])
      .on('progress', (progress) => {
        if (progress.percent) {
          process.stdout.write(`⏳ กำลังประมวลผล: ${progress.percent.toFixed(2)}% เสร็จสิ้น...\r`);
        }
      })
      .on('end', () => {
        console.log(`\n✅ บีบอัดเสร็จสมบูรณ์: ${fileName}`);
        resolve(); // สั่ง resolve เพื่อบอกให้รู้ว่าไฟล์นี้เสร็จแล้ว ให้ไปทำไฟล์ต่อไปได้เลย
      })
      .on('error', (err) => {
        console.error(`\n❌ เกิดข้อผิดพลาดกับไฟล์ ${fileName}:`, err.message);
        reject(err);
      })
      .save(outputFile);
  });
}

// ฟังก์ชันควบคุมการทำงานทั้งหมด
async function main() {
  try {
    // 1. ตรวจสอบและสร้างโฟลเดอร์อัตโนมัติหากยังไม่มี
    await mkdir(inputDir, { recursive: true });
    await mkdir(outputDir, { recursive: true });

    // 2. อ่านรายชื่อไฟล์ทั้งหมดในโฟลเดอร์ input_vdo
    const files = await readdir(inputDir);
    
    // กรองเอาเฉพาะไฟล์วิดีโอ (รองรับ mp4, mov, mkv)
    const videoFiles = files.filter(file => {
      const ext = parse(file).ext.toLowerCase();
      return ['.mp4', '.mov', '.mkv'].includes(ext);
    });

    if (videoFiles.length === 0) {
      console.log(`⚠️ ไม่พบไฟล์วิดีโอในโฟลเดอร์ ${inputDir}`);
      console.log('💡 โปรดนำไฟล์วิดีโอไปใส่ไว้ในโฟลเดอร์ input_vdo แล้วรันใหม่อีกครั้ง');
      return;
    }

    console.log(`🔍 พบไฟล์วิดีโอทั้งหมด ${videoFiles.length} ไฟล์ กำลังเริ่มเข้าคิวประมวลผล...`);

    // 3. วนลูปทำงาน "ทีละไฟล์" แบบเข้าคิวต่อกัน
    for (const file of videoFiles) {
      // ดึงชื่อไฟล์ (name) และนามสกุลไฟล์ (ext) ออกจากกัน
      const { name, ext } = parse(file);
      
      const inputFile = join(inputDir, file);
      // รวมชื่อไฟล์ตามสูตร: ชื่อดั้งเดิม + _compress + นามสกุลเดิม
      const outputFile = join(outputDir, `${name}_compress${ext}`);

      try {
        // ใช้ await เพื่อสั่งให้โปรแกรมรอจนกว่าไฟล์นี้จะเสร็จ ถึงจะวนลูปไปไฟล์ถัดไป
        await compressVideo(inputFile, outputFile, file);
      } catch (error) {
        console.log(`⏭️ ข้ามไฟล์ ${file} เพื่อไปทำไฟล์ถัดไป เนื่องจากมี Error`);
      }
    }

    console.log('\n🎉 ดำเนินการบีบอัดครบทุกไฟล์แล้ว! ตรวจสอบผลลัพธ์ได้ที่โฟลเดอร์ output_vdo');
  } catch (err) {
    console.error('เกิดข้อผิดพลาดในระบบ:', err);
  }
}

// เรียกใช้ฟังก์ชันหลัก
main();