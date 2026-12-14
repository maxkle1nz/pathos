import {serve} from "./n1nd-shared.mjs";
import {readSource} from "./n1nd.mjs";
const root=process.cwd(),home=process.argv[2];
await serve(root,home,(file,query,client)=>readSource(root,{PATHOS_MEMORY_HOME:home,PATHOS_N1ND_CLIENT:client},file,query));
