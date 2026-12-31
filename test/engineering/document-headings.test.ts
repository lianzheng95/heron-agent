import test, {type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import {Store} from "../../server/store.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {createDoc,getDoc,MAX_TITLE} from "../../server/apps/docs/service.js";
import {contentToMarkdown} from "../../server/apps/docs/markdown.js";
import {docToDocx,docToHtml,docToMarkdown} from "../../server/apps/docs/export.js";

function fixture(t:TestContext) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-heading-")),store=new Store(dir),db=officeDb(store);
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return (title:string|undefined,markdown:string)=>{
    const result=createDoc(db,{title,markdown});
    assert.ok(result.ok);
    assert.equal(result.revision,1);
    const view=getDoc(db,result.item.id);
    assert.ok(view.ok);
    assert.deepEqual(view.content,result.content);
    return view;
  };
}

test("a report name and its period survive SQLite and all three document exports",async t=>{
  const create=fixture(t);
  const title="费用审计",heading="费用审计（2026Q4）";
  const {item,content}=create(title,"# "+heading+"\n\n正文");
  assert.equal(item.title,title);
  assert.equal(content.blocks[0].type,"heading");
  assert.equal(content.blocks[0].level,1);
  assert.equal(content.blocks[1].type,"paragraph");
  const zip=await JSZip.loadAsync(await docToDocx(item,content));
  const xml=await zip.file("word/document.xml")!.async("text");
  const html=docToHtml(item,content);
  for(const text of [html.slice(html.indexOf("<body")),docToMarkdown(item,content),xml]){
    assert.ok(text.indexOf(title)>=0 && text.indexOf(title)<text.indexOf(heading));
    assert.ok(text.indexOf(heading)<text.indexOf("正文"));
    assert.equal(text.split(heading).length,2);
  }
});

test("a promoted or repeated title is not duplicated by heading retention",t=>{
  const create=fixture(t);
  for(const title of [undefined,"  ","周报 至 12-20","周报至12-20"]){
    const view=create(title,"\r\n# 周报 至 12-20 ###\r\n说明\r\n# 第二章");
    assert.equal(view.item.title,title?.trim()||"周报 至 12-20");
    assert.equal(view.content.blocks[0].type,"paragraph");
    assert.equal(view.content.blocks.at(-1)?.type,"heading");
    assert.ok(!contentToMarkdown(view.content).includes("周报"));
  }
});

test("a heading may be the only content and may differ in case, punctuation or word boundaries",t=>{
  const create=fixture(t);
  for(const [title,heading] of [["API V1","API v1"],["AB","A B"],["报告（第2版）","报告"],["C","C#"]]){
    const {content}=create(title,"# "+heading);
    assert.equal(content.blocks[0].type,"heading");
    assert.equal(contentToMarkdown(content).trim(),"# "+heading);
  }
  const view=create(undefined,"# C# ###\n说明");
  assert.equal(view.item.title,"C#");
  assert.equal(view.content.blocks[0].type,"paragraph");
});

test("a title length limit cannot silently truncate the original body heading",t=>{
  const create=fixture(t),heading="项".repeat(MAX_TITLE)+"第3版";
  for(const title of [undefined,heading]){
    const {item,content}=create(title,"# "+heading+"\n正文");
    assert.equal(item.title,heading.slice(0,MAX_TITLE));
    assert.ok(contentToMarkdown(content).includes(heading));
  }
});

test("a secondary heading, a later H1 and fenced heading syntax stay in the body",t=>{
  const create=fixture(t);
  for(const markdown of ["## 初稿","说明\n# 初稿","```\n# 初稿\n```"]){
    const {content}=create("初稿",markdown);
    assert.ok(contentToMarkdown(content).includes("初稿"));
  }
});
