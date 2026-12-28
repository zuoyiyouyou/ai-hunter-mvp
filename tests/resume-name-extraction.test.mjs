// 简历姓名抽取 · 回归测试 (2026-12-11)
//
// 锁的是一个批量导入压测时暴露的真缺陷:
//   「姓名: 张三」是中文简历最常见的版式, 但原来的正则**故意排除**了以「姓名」二字
//   开头的行 —— 行首先匹配到「姓名」二字就被挡掉, 冒号后面的真名从头到尾没被读过。
//   单份录入靠模型兜底看不出来, 批量场景下这条正则就是唯一一道保险, 漏了就是
//   「一行候选人没有名字」→ ingest 直接 400 missing_name, 顾问没法批量入库。
//
// 运行: node --test tests/resume-name-extraction.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const P = jiti(path.join(PROJECT_ROOT, "src/lib/resume-postprocess.ts"));
const R = jiti(path.join(PROJECT_ROOT, "src/lib/resume-regex.ts"));

describe("extractNameFromLabel: 显式标签行", () => {
  test("中文全角冒号", () => {
    assert.equal(P.extractNameFromLabel("姓名：张三\n手机号：13900000006"), "张三");
  });

  test("中文半角冒号 + 空格", () => {
    assert.equal(P.extractNameFromLabel("姓名: 李四"), "李四");
  });

  test("姓与名之间有空格", () => {
    assert.equal(P.extractNameFromLabel("姓 名：赵六"), "赵六");
  });

  test("竖线分隔的表格版式", () => {
    assert.equal(P.extractNameFromLabel("姓名|孙七|男|30岁"), "孙七");
  });

  test("表头行不能被当成人名 (姓名|性别|年龄)", () => {
    assert.equal(P.extractNameFromLabel("姓名|性别|年龄|学历"), null);
  });

  test("值后面跟别的信息", () => {
    assert.equal(P.extractNameFromLabel("姓名：张三，男，28岁"), "张三");
    assert.equal(P.extractNameFromLabel("姓名：李四 男 28"), "李四");
  });

  test("三字名不截断", () => {
    assert.equal(P.extractNameFromLabel("姓名：张三丰"), "张三丰");
  });

  test("英文姓名", () => {
    assert.equal(P.extractNameFromLabel("Name: John Smith"), "John Smith");
    assert.equal(P.extractNameFromLabel("Name: John Michael Smith"), "John Michael Smith");
  });

  test("没有标签 → null", () => {
    assert.equal(P.extractNameFromLabel("张伟\n13900000006\n北京"), null);
  });

  test("值为空 → null", () => {
    assert.equal(P.extractNameFromLabel("姓名："), null);
    assert.equal(P.extractNameFromLabel("姓名：无"), null);
  });

  test("尊称不当人名 (于先生)", () => {
    assert.equal(P.extractNameFromLabel("姓名：于先生"), null);
  });

  test("城市/噪声词不当人名", () => {
    assert.equal(P.extractNameFromLabel("姓名：北京"), null);
  });

  test("正文深处(第 15 行之后)的标签不采信", () => {
    // 15 行有内容的正文之后才出现「姓名:」—— 那多半是表格列头, 不是这个人
    const filler = Array.from({ length: 20 }, (_, i) => `第${i + 1}行正文内容`);
    const deep = [...filler, "姓名：深埋的人"].join("\n");
    assert.equal(P.extractNameFromLabel(deep), null);
  });

  test("前 15 行内的标签照样采信", () => {
    const filler = Array.from({ length: 5 }, (_, i) => `第${i + 1}行正文内容`);
    const shallow = [...filler, "姓名：浅埋的人"].join("\n");
    assert.equal(P.extractNameFromLabel(shallow), "浅埋的人");
  });
});

describe("extractCandidateName: 栏目名绝不能被当成人名", () => {
  test("事故回归: 标准版式不能抽出「性别」", () => {
    // 旧启发式只排除了 简历/个人/联系方式/基本信息/求职/姓名/现居/住址,
    // 于是「性别: 男」被当成姓名 —— 而且它让置信度变高, 反而不会触发 LLM 兜底,
    // 错的姓名会一路写进库 (界面上出现一个叫「性别」的候选人)。
    const text = `姓名：李思远
性别：男
年龄：31
手机号：13900000003
邮箱：lisiyuan@example.com
`;
    assert.equal(P.extractCandidateName(text), "李思远");
  });

  test("没有姓名栏时也不能抽出「性别」", () => {
    const text = `个人简历
性别：男
年龄：28
手机：13900000005
`;
    assert.equal(P.extractCandidateName(text), null);
  });

  test("各种栏目名都不能被当成人名", () => {
    for (const word of ["性别", "年龄", "学历", "电话", "手机", "邮箱", "公司", "职位", "城市", "籍贯", "民族", "婚否", "政治面貌", "毕业院校", "专业", "期望", "自我评价", "状态"]) {
      const got = P.extractCandidateName(`个人简历\n${word}：某值\n手机：13900000005\n`);
      assert.notEqual(got, word, `「${word}」不能被当成姓名`);
    }
  });

  test("首行是姓名时照常抽得到", () => {
    assert.equal(P.extractCandidateName("张伟\n13900000006\n北京\n"), "张伟");
  });

  test("显式标签行优先于栏目名", () => {
    assert.equal(P.extractCandidateName("个人简历\n姓名：赵六\n性别：男\n"), "赵六");
  });
});

describe("parseResumeByRegex: 姓名", () => {
  test("「姓名：张三」版式能抽到 (这次修的就是它)", () => {
    const text = `姓名：张三
手机号：13900000006
邮箱：zhangsan@example.com
性别：男
年龄：28
现居城市：北京
工作经历
2018.06 - 至今 中兴通讯 高级工程师
负责 5G 相关研发
教育背景
本科 北京邮电大学
`;
    const r = R.parseResumeByRegex(text);
    assert.equal(r.name, "张三");
    assert.equal(r.phone, "13900000006");
    assert.equal(r.email, "zhangsan@example.com");
  });

  test("首行是姓名的老版式仍然抽得到 (不能被改坏)", () => {
    const r = R.parseResumeByRegex("张伟\n13900000006\n北京\n");
    assert.equal(r.name, "张伟");
  });

  test("标签行优先于首行启发式", () => {
    // 首行是「个人简历」, 真名在第二行的标签里
    const r = R.parseResumeByRegex("个人简历\n姓名：赵六\n13900000006\n");
    assert.equal(r.name, "赵六");
  });

  test("识别出姓名后置信度会提高 (影响是否 fallback LLM)", () => {
    const withLabel = `姓名：张三
手机号：13900000006
邮箱：zhangsan@example.com
性别：男
年龄：28
现居城市：北京
工作经历
2018.06 - 至今 中兴通讯 高级工程师
教育背景
本科 北京邮电大学
`;
    const r = R.parseResumeByRegex(withLabel);
    assert.ok(r.confidence >= 0.7, `置信度应 >= 0.7, 实际 ${r.confidence}`);
    assert.equal(R.shouldFallbackToLLM(r), false, "有姓名的标准简历不该再调模型");
  });
});
