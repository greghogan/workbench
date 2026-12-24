import { projectPaths } from "../../projects/project-paths.js";

// CI already needs Node. Its URL parser is also the parser used by the local
// launcher. Python only reads TOML, before dependencies or Workbench exist.
export function checkoutTool(directory: string): string {
  if (!/^[a-z0-9._/-]+$/i.test(directory) || directory.split("/").includes(".."))
    throw new Error("Invalid CI tool directory");
  const parser = `import json, pathlib, sys
if sys.version_info < (3,11):
    sys.exit(3)
import tomllib
with pathlib.Path("${projectPaths.config}").open("rb") as config:
    tool = tomllib.load(config).get("tool")
if not isinstance(tool,dict) or sorted(tool) != ["repository","revision"] or not all(isinstance(v,str) for v in tool.values()):
    sys.exit("tool pin requires repository and revision fields")
print(json.dumps(tool))`;
  // Both Bash and PowerShell pass a single-quoted program literally. Never
  // interpolate project input into either shell or interpreter source.
  const script = String.raw`const {spawnSync,execFileSync}=require("node:child_process")
const parser=${JSON.stringify(parser)}
function readPin(){
 for(const [command,...flags] of [["python3"],["python"],["py","-3"]]){
  const result=spawnSync(command,[...flags,"-I","-c",parser],{encoding:"utf8"})
  if(result.error?.code==="ENOENT"||result.status===3)continue
  if(result.status!==0)throw new Error("Cannot read [tool] from ${projectPaths.config}")
  console.log("Workbench bootstrap using "+command+" "+execFileSync(command,[...flags,"-I","--version"],{encoding:"utf8"}).trim())
  return JSON.parse(result.stdout)
 }
 throw new Error("Workbench CI bootstrap requires Python 3.11 or newer for TOML (python3, python or py -3)")
}
const {repository,revision}=readPin()
if(!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(revision))throw new Error("Invalid immutable tool.revision")
const source=repository.replace(/^git\+/,"")
if(/[\s\\?#\p{Cc}]/u.test(source)||!/^(?:https|ssh):\/\/[^/]/i.test(source))throw new Error("Invalid tool.repository")
let url
try{url=new URL(source)}catch{throw new Error("Invalid tool.repository")}
if(!url||!url.hostname||url.password||/^[^/]+\/\/[^/]*:@/i.test(source)||(url.protocol==="https:"&&url.username))throw new Error("Invalid tool.repository")
const git=(...args)=>execFileSync("git",args,{stdio:"inherit"})
git("init","--object-format="+(revision.length===64?"sha256":"sha1"),"${directory}")
git("-C","${directory}","remote","add","origin",url.href)
git("-C","${directory}","fetch","--depth","1","origin",revision)
git("-C","${directory}","checkout","--detach",revision)
const read=(...args)=>execFileSync("git",["-C","${directory}",...args],{encoding:"utf8"}).trim()
if(read("rev-parse","HEAD")!==revision||read("config","--local","--get","remote.origin.url")!==url.href)
 throw new Error("Workbench checkout differs from the configured repository or revision")
require("node:fs").writeFileSync("${directory}/workbench-source.json",JSON.stringify({schema_version:1,repository,revision}),{flag:"wx"})`;
  if (script.includes("'")) throw new Error("CI bootstrap must be a literal command");
  return "node -e '" + script + "'";
}
