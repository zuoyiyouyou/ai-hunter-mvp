// 简历批量导入 · 文件格式处理 回归测试 (2026-12-14)
//
// 起因: 维护者 12-14 截图里「批量导入简历」卡片被两条蓝线横穿 —— 查下来是
// **卡片边框**, 不是标注笔迹 (全局 .h-btn 写死 height:32px, 两行内容溢出)。
// 顺手用生产接口实测四种格式时, 又挖出两个真 bug:
//
//   1) **.html 抽出 0 字** —— resume-parser.ts 的 html 分支只读 `content`,
//      而批量导入传的是 { content:"", contentBase64:<base64> } ⇒ 永远拿到空串
//      ⇒ 界面上报"文件里没抽到文字"。单份录入走另一条路, 所以一直没暴露。
//
//   2) **.doc (Word 97-2003) 静默出乱码** —— detectSource 把它判成 "manual",
//      按 utf8 直解 OLE 二进制 ⇒ 4102 个乱码字符, 还**通过了** 40 字下限,
//      于是白白调一次 LLM, 结果姓名/公司/职位全空, 界面却显示"待入库"。
//      用户完全看不出是格式问题。
//
// 本文件锁住这两条 + 正常的 .docx/.txt/.html 仍然走得通。
//
// 运行: node --test tests/resume-batch-formats.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import zlib from "node:zlib";

const jiti = getJiti();
const R = jiti(path.join(PROJECT_ROOT, "src/lib/resume-parser.ts"));
const B = jiti(path.join(PROJECT_ROOT, "src/lib/resume-batch.ts"));

// ---- 复刻 resume-batch.ts 的 detectSource + preprocessToText 调用 ----
function detectSource(fileName) {
  const ext = (fileName.toLowerCase().split(".").pop() || "").replace(/[^a-z0-9]/g, "");
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "html" || ext === "htm") return "html";
  return "manual";
}

async function batchExtract(fileName, bytes) {
  const source = detectSource(fileName);
  const text = await R.preprocessToText(
    source === "manual"
      ? { source: "manual", content: Buffer.from(bytes).toString("utf8") }
      : { source, content: "", contentBase64: Buffer.from(bytes).toString("base64") },
  );
  return { source, text };
}

/**
 * 造一个最小可用的 .docx (mammoth 认的 WordprocessingML 包, 必须是真 zip)。
 *
 * ⚠️ 不用系统 `zip` 命令 —— 那在 CI / Windows 上不一定存在, 测试会假失败。
 * 这里用 Node 内置 zlib 手写最小 zip (store 或 deflate + local header + central directory)。
 */
function buildDocx(file, lines) {
  const ct =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    "</Types>";
  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    "</Relationships>";
  const paras = lines
    .map((l) => `<w:p><w:r><w:t xml:space="preserve">${l}</w:t></w:r></w:p>`)
    .join("");
  const doc =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${paras}</w:body></w:document>`;

  const entries = [
    { name: "[Content_Types].xml", data: Buffer.from(ct, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rels, "utf8") },
    { name: "word/document.xml", data: Buffer.from(doc, "utf8") },
  ];

  // ---- 最小 zip 写入 (deflate) ----
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  const crc32 = (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };

  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const comp = zlib.deflateRawSync(e.data);
    const crc = crc32(e.data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); // local file header sig
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0, 6); // flags
    lh.writeUInt16LE(8, 8); // method = deflate
    lh.writeUInt16LE(0, 10); // mod time
    lh.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); // central dir sig
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0, 8); // flags
    ch.writeUInt16LE(8, 10); // method
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30); // extra len
    ch.writeUInt16LE(0, 32); // comment len
    ch.writeUInt16LE(0, 34); // disk number
    ch.writeUInt16LE(0, 36); // internal attrs
    ch.writeUInt32LE(0, 38); // external attrs
    ch.writeUInt32LE(offset, 42); // relative offset
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(file, Buffer.concat([...locals, centralBuf, eocd]));
  return file;
}

describe("批量导入 · 文件格式处理 (2026-12-14)", () => {
  test("HTML: 走 contentBase64 也能抽出正文 (原来恒为 0 字)", async () => {
    const html = Buffer.from(
      "<html><body><h1>李八</h1><p>辉烨集团 人事专员 2022-2024</p>" +
        "<p>现任: 重庆建桥高新技术发展(集团)有限公司</p></body></html>",
      "utf8",
    );
    const { source, text } = await batchExtract("resume.html", html);
    assert.equal(source, "html");
    assert.ok(
      text.includes("李八"),
      `HTML 应抽出姓名, 实际抽到: ${JSON.stringify(text.slice(0, 80))}`,
    );
    assert.ok(text.includes("辉烨集团"), "HTML 应抽出公司名");
    assert.ok(text.includes("重庆建桥高新技术发展"), "HTML 应抽出完整公司名");
  });

  test("HTML: content 有值时仍走原路径 (单份录入不受影响)", async () => {
    const html = "<div>张三 深圳市某某科技有限公司</div>";
    const text = await R.preprocessToText({ source: "html", content: html });
    assert.ok(text.includes("张三"), `应抽出姓名, 实际: ${JSON.stringify(text.slice(0, 60))}`);
  });

  test("TXT: 纯文本直传, 中文不乱码", async () => {
    const txt = Buffer.from(
      "姓名：王九\n深圳市斯比克斯科技有限公司\n职位：高级BD\n2021.03-至今\n",
      "utf8",
    );
    const { source, text } = await batchExtract("resume.txt", txt);
    assert.equal(source, "manual");
    assert.ok(text.includes("王九"), `TXT 应原样抽出, 实际: ${JSON.stringify(text.slice(0, 60))}`);
    assert.ok(text.includes("斯比克斯"), "TXT 应原样抽出公司名");
  });

  test("DOCX: 真实 Word 包能抽出正文", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-docx-"));
    const file = buildDocx(path.join(dir, "r.docx"), [
      "姓名：孙七",
      "深圳市斯比克斯科技有限公司 高级BD 2021.03-至今",
    ]);
    const { source, text } = await batchExtract("r.docx", fs.readFileSync(file));
    assert.equal(source, "docx");
    assert.ok(text.includes("孙七"), `DOCX 应抽出姓名, 实际: ${JSON.stringify(text.slice(0, 80))}`);
    assert.ok(text.includes("斯比克斯"), "DOCX 应抽出公司名");
  });

  test("DOC (Word 97-2003): 被识别出来并拦下, 不再当 utf8 直解成乱码", () => {
    assert.equal(B.isLegacyDoc("候选人简历.doc"), true, ".doc 必须被识别为老式 Word");
    assert.equal(B.isLegacyDoc("RESUME.DOC"), true, "大小写不敏感");
    assert.equal(B.isLegacyDoc("resume.docx"), false, ".docx 是支持的, 不能误判");
    assert.equal(B.isLegacyDoc("resume.pdf"), false);
    assert.equal(B.isLegacyDoc("resume.txt"), false);
    assert.equal(B.isLegacyDoc("resume.html"), false);
  });
});
