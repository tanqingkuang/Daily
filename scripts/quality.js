// Measure both CommonJS imports and the renderer's script-level references.
const fs = require("node:fs");
const path = require("node:path");
const {parse} = require("acorn");
const files = ["app.js","electron-main.js","preload.js","migrate.js",
  ...fs.readdirSync("core").filter(f=>f.endsWith(".js")).map(f=>"core/"+f)];
const sources = new Map(files.map(f=>[f,fs.readFileSync(f,"utf8")]));
const globals = new Map();
for (const [file,source] of sources) {
  const match = /^const (\w+) = \(\(\) => \{/m.exec(source);
  if (match) globals.set(match[1],file);
}
const deps = new Map(files.map(f=>[f,new Set()]));
const functions = [];
const decisions = new Set(["IfStatement","ForStatement","ForOfStatement","ForInStatement",
  "WhileStatement","DoWhileStatement","SwitchCase","CatchClause","ConditionalExpression"]);
function walk(file,node,parent,fn,depth=0) {
  if (!node?.type) return;
  const targets = deps.get(file);
  if (node.type==="CallExpression" && node.callee.name==="require") {
    const name = node.arguments[0]?.value;
    if (name?.startsWith(".")) {
      const target = path.posix.join(path.posix.dirname(file),name);
      targets.add(target.endsWith(".js") ? target : target+".js");
    }
  }
  if (/Function/.test(node.type)) {
    fn = {file,name:node.id?.name || parent.id?.name || "anonymous",line:node.loc.start.line,
      lines:node.loc.end.line-node.loc.start.line+1,depth:0,complexity:1};
    if (parent.type!=="CallExpression" || parent.callee!==node) functions.push(fn);
    depth=0;
  }
  if (fn && decisions.has(node.type)) fn.depth=Math.max(fn.depth,++depth);
  if (fn && (decisions.has(node.type) || node.type==="LogicalExpression")) fn.complexity++;
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach(c=>walk(file,c,node,fn,depth));
    else if (child?.type) walk(file,child,node,fn,depth);
  }
}
for (const [file,source] of sources) {
  const ast = parse(source,{ecmaVersion:"latest",locations:true,ranges:true});
  const {globalScope} = require("eslint-scope").analyze(ast,{ecmaVersion:2024,sourceType:"script"});
  for (const {identifier:{name}} of globalScope.through)
    if (globals.has(name) && globals.get(name)!==file) deps.get(file).add(globals.get(name));
  walk(file,ast);
}

// Two files are in the same component iff each can reach the other.
function reachable(file,seen=new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const next of deps.get(file)||[]) reachable(next,seen);
  return seen;
}
const paths = new Map(files.map(file=>[file,reachable(file)]));
const cycles = new Set();
for (const file of files) {
  const group = files.filter(f=>paths.get(file).has(f) && paths.get(f).has(file));
  if (group.length>1 || deps.get(file).has(file)) cycles.add(group.sort().join(","));
}
const modules = files.map(file=>({file,lines:sources.get(file).trimEnd().split("\n").length,dependencies:deps.get(file).size}));
const top = (items,key)=>items.toSorted((a,b)=>b[key]-a[key]).slice(0,5);
console.log(JSON.stringify({files:files.length,cycles:[...cycles],largest:top(modules,"lines"),
  coupling:top(modules,"dependencies"),long:top(functions,"lines"),complex:top(functions,"complexity"),
  deep:top(functions,"depth"),over100:functions.filter(f=>f.lines>100).length},null,2));
