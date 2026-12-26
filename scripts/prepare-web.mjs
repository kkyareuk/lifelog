import {access,mkdir,readFile,readdir,rm,writeFile} from "node:fs/promises";
import {execFile} from "node:child_process";
import {relative} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {prepareGameWebp} from './prepare-game-webp.mjs';

const root=new URL("../",import.meta.url);
const output=new URL("../dist/",import.meta.url);
const rootPath=fileURLToPath(root),execFileAsync=promisify(execFile);

async function readSource(source,encoding=null){
  try{return await readFile(source,encoding??undefined)}catch(error){
    if(error?.code!=="EPERM")throw error;
    const sourcePath=fileURLToPath(source),repoPath=relative(rootPath,sourcePath).replaceAll("\\","/");
    const {stdout}=await execFileAsync("git",["show",`HEAD:${repoPath}`],{cwd:rootPath,encoding:null,maxBuffer:64*1024*1024});
    console.warn(`OneDrive 원본 대신 Git 기록에서 읽음: ${repoPath}`);
    return encoding?stdout.toString(encoding):stdout;
  }
}

const includedDirectories=new Set([
  "features",
  "assets",
  "fonts",
  "icons",
  "SB_Aggro",
  "shop-assets",
  "theme-assets",
  "vendor",
  "world-assets"
]);

const includedFiles=new Set(["desktop-village.css","character-secrets.css","storage-ui.css","court-world.css","court-world-ui.js","court-world-data.js","home-canvas.css","character-money.css","career.css","building-interior.css","apple-login.js","apple-login.css","title-screen.css",
  "banner-ads.css","diamond-shop.css","diamond-shop.js","shop-coupons.js",
  "relationship-context.js",
  "occupant-panel.js","relationship-metrics.js","relationship-letters.js","speech-reviewed.js","speech-letter-source.js","life-needs.js","life-settings.js","life-tasks.js","automatic-activities.js","group-member-profile.css","group-member-profile.js","supporter-credits.css","supporter-credits.js","supporter-model.js","supporter-data.js",
  "character-placement.js","character-mood.js","character-scene-image.js","life-log-localization.js","building-recovery.js","observe-responsive.js",
  "direct-steps.js","meeting-journey.js","group-push.js","creative-options.js","shared-world.js","drink-log.js","settings-transfer.js","native-json-export.js","profile-document-export.js","multiplayer-art.js","dictionary.js","world-transfer.css","mailbox.css","multiplayer-directory.css","dictionary.css","dictionary-copy.js","notification-mail.js","home-editor-ui.js","home-editor-ui.css","home-editor-position.css","groups.js","groups.css",
  "_headers",
  "app-ads.txt",
  "index.html",
  "login.html",
  "terms.html",
  "privacy.html",
  "payment.html",
  "payment-success.html",
  "payment-fail.html",
  "manifest.webmanifest",
  "social-preview.png",
  "app.css","clothing-help.css","weekly-timetable.css","home-social-ui.css","intro-tour.css",
  "character-book.css",
  "shop.css",
  "font-preferences.css",
  "home-scene-layout.css",
  "interface-system.css",
  "story-themes.css",
  "theme.css",
  "town-fit.css",
  "ui-theme-sample.css",
  "app.js",
  "audio.js",
  "walking-gaits.js",
  "auth.js",
  "character-notifications.js",
  "config.js",
  "local-media.js","in-game-feedback.js","discovery-feedback.js","furniture-drag.js", "furniture-drag-size.js","snapshot-codec.js","snapshot-worker.js","snapshot-worker-client.js",
  "furniture-layout.js","furniture-sprites.js","scene-depth.js",
  "home-simulation.js",
  "home-surfaces.js",
  "room-layout.js",
  "room-permissions.js","room-activities.js",
  "mood-event-causes.js",
  "simulation.js",
  "speech-styles.js",
  "contact-voice.js",
  "achievements.js",
  "state.js",
  "account-storage.js",
  "town-lighting.js",
  "town-profile.js",
  "sw.js",
  "sync-merge.js",
  "views.js"
]);

async function copyDirectory(source,target){
  await mkdir(target,{recursive:true});
  for(const entry of await readdir(source,{withFileTypes:true})){
    const from=new URL(`${entry.name}${entry.isDirectory()?"/":""}`,source);
    const to=new URL(`${entry.name}${entry.isDirectory()?"/":""}`,target);
    if(entry.isDirectory())await copyDirectory(from,to);
    else await writeFile(to,await readSource(from));
  }
}

await rm(output,{recursive:true,force:true});
await mkdir(output,{recursive:true});

for(const entry of await readdir(root,{withFileTypes:true})){
  if(entry.isDirectory()){
    if(includedDirectories.has(entry.name)){
      await copyDirectory(new URL(`${entry.name}/`,root),new URL(`${entry.name}/`,output));
    }
    continue;
  }
  if(includedFiles.has(entry.name)){
    await writeFile(new URL(entry.name,output),await readSource(new URL(entry.name,root)));
  }
}

const requiredFiles=[
  "index.html",
  "app.js",
  "audio.js",
  "walking-gaits.js",
  "character-book.css",
  "shop.css",
  "furniture-layout.js","furniture-sprites.js","scene-depth.js",
  "home-simulation.js",
  "home-surfaces.js",
  "room-layout.js",
  "views.js",
  "state.js",
  "groups.js",
  "groups.css",
  "observe-responsive.js",
  "town-profile.js",
  "sw.js",
  "manifest.webmanifest",
  "_headers",
  "app-ads.txt",
  "icons/icon-192.png",
  "icons/icon-512.png"
];
for(const file of requiredFiles)await readFile(new URL(file,output));

const outputPath=fileURLToPath(output);
const sourceWorker=await readSource(new URL("sw.js",root),"utf8");
const cacheParts=sourceWorker.match(/const CACHE_VERSION="drawer-village-((?:web|public|internal)\d+)-(\d{8})"/);
if(!cacheParts)throw new Error("서비스워커 버전 형식이 올바르지 않습니다.");
const expectedModuleCache=cacheParts[2]+cacheParts[1];
const expectedWorkerCache=`drawer-village-${cacheParts[1]}-${cacheParts[2]}`;
for(const entry of await readdir(output)){if(!/\.(js|css|html)$/.test(entry))continue;const url=new URL(entry,output),source=await readFile(url,"utf8");await writeFile(url,source.replace(/202609(?:09|10)dev305/g,expectedModuleCache))}
const relativeImports=source=>{
  const found=[];
  const pattern=/(?:from\s*|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g;
  let match;
  while((match=pattern.exec(source)))found.push(match[1]);
  return found;
};
const moduleQueue=["app.js"],visitedModules=new Set();
while(moduleQueue.length){
  const name=moduleQueue.shift();
  if(visitedModules.has(name))continue;
  visitedModules.add(name);
  const moduleUrl=new URL(name,output);
  const originalSource=await readFile(moduleUrl,"utf8");
  // Native packaging also discovers newer modules. Give unversioned imports
  // the same identity in web output without changing the working source.
  const source=originalSource.replace(/202609(?:09|10)dev305/g,expectedModuleCache).replace(/((?:from\s*|import\s*\(\s*|import\s+)["'])(\.[^"'?]+\.js)(["'])/g,
    (_all,prefix,path,quote)=>`${prefix}${path}?v=${expectedModuleCache}${quote}`);
  if(source!==originalSource)await writeFile(moduleUrl,source);
  for(const specifier of relativeImports(source)){
    const importedUrl=new URL(specifier,moduleUrl);
    if(importedUrl.pathname.endsWith(".js")&&importedUrl.searchParams.get("v")!==expectedModuleCache){
      throw new Error(`${name}의 모듈 캐시 키가 일치하지 않습니다: ${specifier}`);
    }
    const dependencyUrl=new URL(specifier,moduleUrl);dependencyUrl.search="";dependencyUrl.hash="";
    const dependencyName=relative(outputPath,fileURLToPath(dependencyUrl)).replaceAll("\\","/");
    if(dependencyName.startsWith("../"))throw new Error(`${name}이 웹 배포 폴더 밖의 모듈을 참조합니다: ${specifier}`);
    // Follow the actual import graph, as the native packager does. A new
    // runtime module must not disappear merely because the seed list is old.
    try{await access(dependencyUrl)}catch(error){
      if(error.code!=="ENOENT"||!dependencyName.endsWith(".js"))throw error;
      const sourceUrl=new URL(dependencyName,root);
      await mkdir(new URL("./",dependencyUrl),{recursive:true});
      await writeFile(dependencyUrl,await readSource(sourceUrl));
    }
    if(dependencyName.endsWith(".js"))moduleQueue.push(dependencyName);
  }
}

const index=await readFile(new URL("index.html",output),"utf8");
for(const tag of index.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)){
 const href=tag[0].match(/href=["']([^"']+)["']/i)?.[1];
 if(!href||/^(https?:|data:)/i.test(href))continue;
 const file=new URL(href,output);file.search="";file.hash="";
 try{await access(file)}catch(error){
  const name=relative(outputPath,fileURLToPath(file)).replaceAll("\\","/");
  if(error.code!=="ENOENT"||name.startsWith("../")||!name.endsWith(".css"))throw error;
  await mkdir(new URL("./",file),{recursive:true});await writeFile(file,await readSource(new URL(name,root)));
 }
}
const app=await readFile(new URL("app.js",output),"utf8");
const serviceWorker=await readFile(new URL("sw.js",output),"utf8");
if(!index.includes(expectedModuleCache))throw new Error("최신 웹 UI 캐시 표식이 index.html에 없습니다.");
if(!app.includes(expectedModuleCache))throw new Error("최신 앱 모듈 표식이 app.js에 없습니다.");
if(!index.includes(expectedModuleCache))throw new Error("최신 글꼴 CSS 캐시 표식이 index.html에 없습니다.");
if(!index.includes(expectedModuleCache)||!app.includes(expectedModuleCache))throw new Error("최신 인지·감각 UI 캐시 표식이 없습니다.");
if(!serviceWorker.includes(expectedWorkerCache))throw new Error("최신 서비스워커 캐시 표식이 없습니다.");

if(process.env.DRAWER_WEBP!=='0')await prepareGameWebp(output);
console.log(`Cloudflare Pages용 최신 웹 파일과 모듈 ${visitedModules.size}개를 dist 폴더에 준비했습니다.`);
