import {serve} from "./n1nd-shared.mjs";
import {readSource} from "./n1nd.mjs";
const root=process.cwd(),[registry,home,origin]=process.argv.slice(2);
await serve(root,registry,(file,query,client)=>readSource(root,{PATHOS_MEMORY_HOME:home,PATHOS_N1ND_ORIGIN:origin,PATHOS_N1ND_CLIENT:client},file,query));
