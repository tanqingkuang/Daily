const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

function cycles(t,files) {
  const cwd = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"daily-quality-"));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  fs.mkdirSync(path.join(cwd,"core"));
  for (const [file,source] of Object.entries({"app.js":"","migrate.js":"","electron-main.js":"","preload.js":"",...files}))
    fs.writeFileSync(path.join(cwd,file),source);
  return JSON.parse(execFileSync(process.execPath,[require.resolve("../scripts/quality")],{cwd})).cycles;
}

test("依赖检查识别显式 JS 后缀",t=>{
  assert.equal(cycles(t,{"app.js":'require("./core/a.js")',"core/a.js":'require("../app")'}).length,1);
});
test("属性名和局部变量不是跨模块引用",t=>{
  assert.deepEqual(cycles(t,{"app.js":"const App = (() => {return Foo;})();",
    "core/a.js":"const Foo = (() => { function x(App){return App;} return {App:1}; })();"}),[]);
});
test("重叠环计为一个强连通分量",t=>{
  assert.equal(cycles(t,{"app.js":'require("./core/a"); require("./core/b")',
    "core/a.js":'require("../app")',"core/b.js":'require("../app")'}).length,1);
});
