#!/usr/bin/env bun
/**
 * Maintainer check for 「공식 문서 팔로업」: reads the providers' official model pages (the same fixed URLs the
 * app follows) and lists text-model ids that src/modelPromptingDocs.ts does not name in `knownModels`, and fingerprints
 * every official guidance page in src/officialGuidanceDocs.ts (prompting, eval, judge CLI) against its reviewed copy.
 *
 *   bun scripts/check-model-docs.ts          # human-readable report
 *   bun scripts/check-model-docs.ts --json   # for an agent
 *
 * Exit 0 when every page was read (new ids and edited guides are listed for a person, not a failure); exit 1 when a
 * page could not be read or no model id was found on it — the page moved or changed shape, so the registry needs a look.
 * When a provider ships a new general-purpose model: add it to `knownModels` (newest family first), re-check that
 * `modelsUrl`/`promptingUrl` still resolve, move MODEL_PROMPTING_DOCS_REVIEWED_AT, and run the tests.
 * When a guide was edited: read it against its `consumers`, update that code if the guidance changed, then put the
 * printed fingerprint in `reviewedSha256` and today in `reviewedAt` (a judge-CLI page also moves EVAL_JUDGE_REVIEWED_*).
 */
import {MODEL_DOCS_PROVIDERS,MODEL_PROMPTING_DOCS_REVIEWED_AT,extractModelIds,isModelDocsHost} from '../src/modelPromptingDocs';
import {OFFICIAL_GUIDANCE_DOCS} from '../src/officialGuidanceDocs';
import {readOfficialGuidance} from '../src/officialGuidanceFetch';

const json=process.argv.includes('--json');
const report=await Promise.all(MODEL_DOCS_PROVIDERS.map(async provider=>{
  try{
    const response=await fetch(provider.watchUrl,{redirect:'follow',signal:AbortSignal.timeout(20_000),headers:{'user-agent':'AgentsToZ-model-docs-check'}});
    if(!isModelDocsHost(provider,response.url))return {provider:provider.id,error:`redirected to ${response.url}`};
    if(!response.ok)return {provider:provider.id,error:`HTTP ${response.status}`};
    const ids=extractModelIds(provider,await response.text());
    if(!ids.length)return {provider:provider.id,error:'no model id found — the page changed shape'};
    return {provider:provider.id,known:provider.knownModels.filter(id=>ids.includes(id)),missingFromPage:provider.knownModels.filter(id=>!ids.includes(id)),
      notInRegistry:ids.filter(id=>!provider.knownModels.includes(id))};
  }catch(error){return {provider:provider.id,error:error instanceof Error?error.message:String(error)};}
}));
const guidance=await Promise.all(OFFICIAL_GUIDANCE_DOCS.map(async doc=>{
  const read=await readOfficialGuidance(doc,(url,init)=>fetch(url,init),20_000);
  return 'error' in read?{id:doc.id,url:doc.url,error:read.error}
    :{id:doc.id,url:doc.url,purpose:doc.purpose,reviewedAt:doc.reviewedAt,changed:read.sha256!==doc.reviewedSha256,sha256:read.sha256,consumers:doc.consumers};
}));
if(json)console.log(JSON.stringify({reviewedAt:MODEL_PROMPTING_DOCS_REVIEWED_AT,report,guidance},null,2));
else{
  console.log(`Registry reviewed ${MODEL_PROMPTING_DOCS_REVIEWED_AT}`);
  for(const item of report){
    if('error' in item){console.log(`\n${item.provider}: ERROR ${item.error}`);continue;}
    console.log(`\n${item.provider}: ${item.known.length} known on page`);
    if(item.missingFromPage.length)console.log(`  registry ids no longer on the page: ${item.missingFromPage.join(', ')}`);
    console.log(`  on the page, not in knownModels (${item.notInRegistry.length}): ${item.notInRegistry.join(', ')||'—'}`);
  }
  console.log('\nOfficial guidance pages:');
  for(const item of guidance){
    if('error' in item){console.log(`  ${item.id}: ERROR ${item.error} — ${item.url}`);continue;}
    console.log(`  ${item.id} (${item.purpose}): ${item.changed?`EDITED since ${item.reviewedAt} — read ${item.url} against ${item.consumers.join('; ')}; new reviewedSha256 ${item.sha256}`:`unchanged since ${item.reviewedAt}`}`);
  }
}
process.exit(report.some(item=>'error' in item)||guidance.some(item=>'error' in item)?1:0);
