// Run against built assets in an isolated staging container. All API calls
// are intercepted, including uploads and analytics. No account is required.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const source = await readFile(new URL("../src/lib/client-state-version.ts", import.meta.url), "utf8");
const version = /const CURRENT_VERSION = "([^"]+)"/.exec(source)?.[1];
assert.ok(version);
const origin = "http://127.0.0.1:4141";
const program = {
  id: 728, name: "BSc (Hons) Bachelor of Science – Biomedical Sciences",
  universityId: 52, universityName: "Example University", universityCountry: "Canada",
  country: "Canada", city: "Niagara Falls", degree: "Bachelor", language: "English", field: "Sciences",
  currency: "CAD", tuitionFee: 20000, intakes: ["Sep"],
};
const requirements = ["diploma_certificate", "diploma_transcript", "passport", "photo", "cv", "other_certificates_documents"];
const graduateRequirements = ["bachelors_certificate","bachelors_transcript","passport","photo","diploma_recognition",
  "cv","lor","ielts_pte_gre_gmat_toefl_duolingo","other_certificates_documents"];
const stageKey = "stage_1700000000001";
const stages = [
  {key:"app_fee_paid",label:"Fee paid",uploadPermissionLevel:"everyone"},
  {key:stageKey,label:"Awaiting Payment",uploadPermissionLevel:"everyone"},
  {key:"stage_1700000000002",label:"Example".repeat(15),uploadPermissionLevel:"admin_only"},
].map((stage, index) => ({...stage, entityType:"application",id:index+1,sortOrder:index,variant:"open"}));
const application = {id:777,studentId:101,programId:728,stage:stageKey,universityName:program.universityName,
  programName:program.name,createdAt:"2026-01-01T00:00:00Z"};
const user = { id: 72, firstName: "Sample", lastName: "Candidate", role: "student", isActive: true, emailVerified: true,
  email: "student@example.invalid", permissions: [], createdAt: "2026-01-01T00:00:00Z" };
const sampleFiles = requirements.slice(0, 4).map((type, index) => ({
  id: index+1, type, name: index === 1 ? "Transcript_" + "long".repeat(19) + ".pdf" : "Sample " + type.replaceAll("_"," ") + ".pdf",
  status: "pending", createdAt: user.createdAt,
}));
const browser = await chromium.launch({headless:true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {})});
try {
  for (const lang of ["en", "tr", "ar"]) {
    const dict = JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${lang}.json`, import.meta.url), "utf8"));
    const page = await browser.newPage({viewport:{width:1440,height:920}, serviceWorkers:"block"});
    page.setDefaultTimeout(9000);
    const errors = [], writes = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(({version,lang}) => {
      localStorage.setItem("edcons_client_state_version", version);
      localStorage.setItem("edcons_lang", lang);
      localStorage.setItem("course-finder-view-mode", "grid");
    }, {version,lang});
    let incomplete = false, viewer = user;
    await page.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (!p.startsWith("/api/")) {
        const file = path.resolve(root, req.isNavigationRequest() ? "index.html" : decodeURIComponent(p.slice(1)));
        if (!file.startsWith(root) || req.method() !== "GET") return route.abort();
        const data = await readFile(file).catch(()=>null);
        if (!data) return route.fulfill({status:404,body:""});
        return route.fulfill({path:file});
      }
      if (p.endsWith("/events")) return route.fulfill({contentType:"text/event-stream",body:": fixture\n\n"});
      if (req.method() !== "GET" && !p.startsWith("/api/activity/")) writes.push(p);
      const api = {
        "/api/auth/me": {...viewer,language:lang},
        "/api/students/me/application-stages": stages,
        "/api/students/me/missing-docs": [],
        "/api/pipeline-stages/application": stages,
        "/api/applications": {data:[application],meta:{page:1,total:1,totalPages:1}},
        "/api/applications/777": application,
        "/api/applications/777/alternatives": {offers:[],decisions:[],canPrepare:false},
        "/api/students/101/follow-ups": [],
        "/api/programs/728/document-requirements": [],
        "/api/applications/777/stage-documents": [{id:7,stage:"stage_1700000000003",fileName:"sample.pdf",createdAt:user.createdAt}],
        "/api/applications/777/missing-doc-notes": [],
        "/api/applications/777/notes": [],
        "/api/students/me": {...user,id:101,userId:user.id,nationality:"Turkey",updatedAt:user.createdAt},
        "/api/students/me/document-intake/provider-policy": lang === "tr" ? {} : {
          hash: "synthetic", providers: [{provider:"Sample",model:"Offline"}], fallbackCount:0,
        },
        "/api/documents": incomplete ? sampleFiles.slice(2) : sampleFiles,
        "/api/settings/available-years": {years:[2026]},
        "/api/course-finder/applicant-context": {source:"student",nationalityCode:"TR",countries:[{name:"Turkey",code:"TR"}]},
        "/api/course-finder": {data:[program],total:1,page:1,limit:24},
        "/api/course-finder/filters": {countries:["Canada"],cities:[],degrees:["Bachelor"],universities:[],languages:["English"],fields:["Sciences"]},
        "/api/catalog-options": {grouped:{documents:[]}},
        "/api/countries": {data:[{name:"Turkey",code:"TR"}]},
        "/api/public/programs/728/document-requirements": (incomplete ? graduateRequirements : requirements).map((documentType, i)=>({documentType,mandatory:i<4,sortOrder:i})),
        "/api/notification-preferences": {preferences:{popup:false}},
        "/api/wishlists": [],
      };
      return route.fulfill({json:api[p] ?? (p.includes("notification") || p.includes("popup") ? [] : {})});
    });
    const dialog = page.locator(".application-dialog");
    const cards = dialog.locator(".application-documents section");
    const open = async () => {
      await page.goto(origin+"/student/course-finder");
      await page.getByRole("button",{name:dict.courseFinderPage.apply}).first().click();
      await cards.first().locator("bdi").waitFor();
    };
    try {
      await open();
      assert.equal(await cards.count(),6);
      assert.equal(await cards.locator("bdi").count(),4);
      const text = await dialog.innerText();
      assert.doesNotMatch(text,/apply\.docLabel_|docTypes\.|programDocTypes\.|other_certificates_documents/);
      assert.ok(text.includes(dict.docTypes.diploma_certificate));
      assert.ok(text.includes(dict.docTypes.other_certificates_documents));
      const review = dialog.getByRole("button",{name:dict.apply.continueToReview});
      assert.ok(await review.isEnabled());
      const checkGrid = async width => {
        await page.setViewportSize({width,height:width === 320 ? 640 : 920});
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
        const layout = await dialog.evaluate(el => {
          const grid=el.querySelector(".application-documents");
          const over = [...el.querySelectorAll(".application-documents section, .application-documents span, h4, bdi, button, h2")].filter(node=>
            node.scrollWidth > node.clientWidth+1 || node.scrollHeight > node.clientHeight+1);
          const outside=[...grid.querySelectorAll("h4, bdi, button, span")].filter(node=>{
            const b=node.getBoundingClientRect(),c=node.closest("section").getBoundingClientRect();
            return b.left<c.left-1 || b.right>c.right+1 || b.top<c.top-1 || b.bottom>c.bottom+1;
          });
          const green = grid.querySelectorAll("section.bg-emerald-50:has(bdi)").length;
          return {green, columns:getComputedStyle(grid).gridTemplateColumns.split(" ").length, overflow:el.scrollWidth-el.clientWidth,
            clipped:over.map(node=>node.tagName+":"+node.innerText.slice(0,30)), outside:outside.length, dir:getComputedStyle(el).direction};
        });
        assert.deepEqual(layout,{green:incomplete?2:4,columns:width<640?2:4,overflow:0,clipped:[],outside:0,dir:lang==="ar"?"rtl":"ltr"});
      };
      for (const width of [1440,768,390,320]) await checkGrid(width);
      await cards.first().getByRole("button").click();
      const intake = page.getByRole("dialog").last();
      await intake.getByText(dict.docTypes.diploma_certificate, {exact:true}).waitFor();
      await page.keyboard.press("Escape");
      await dialog.getByRole("button",{name:dict.apply.continueToReview}).waitFor();
      assert.equal(await cards.locator("bdi").count(),4);
      await cards.last().getByRole("button").click();
      await intake.getByText(dict.docTypes.other_certificates_documents,{exact:true}).waitFor();
      await intake.locator("input[type=file]").setInputFiles({name:"Example.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\n%%EOF")});
      await intake.locator("select").first().waitFor();
      if (lang === "tr") {
        await intake.getByText(dict.studentIntake.unavailable,{exact:true}).waitFor();
        assert.ok(await intake.getByRole("button",{name:dict.studentIntake.read,exact:true}).isDisabled());
        assert.ok(await intake.getByRole("button",{name:dict.studentIntake.saveOnly,exact:true}).isEnabled());
      } else {
        await intake.getByText("1. Sample · Offline",{exact:true}).waitFor();
      }
      assert.equal(await intake.locator("select").first().inputValue(),"other_certificates_documents");
      assert.equal(await intake.locator("option:checked").first().innerText(),dict.docTypes.other_certificates_documents);
      incomplete = true;
      await page.goto(origin+"/student/course-finder");
      await page.getByRole("button",{name:dict.courseFinderPage.apply}).first().click();
      await cards.nth(2).locator("bdi").waitFor();
      assert.equal(await cards.count(),9);
      for (const width of [1440,768,390,320]) await checkGrid(width);
      assert.ok(await review.isDisabled());
      assert.doesNotMatch(await dialog.innerText(),/apply\.docLabel_|docTypes\.|programDocTypes\./);
      for (const role of ["student","staff","agent"]) {
        viewer = {
          student: user,
          staff: {...user,id:82,role:"staff",permissions:["applications.view","documents.view"]},
          agent: {...user,id:83,role:"agent",permissions:["applications","documents"]},
        }[role];
        // Keep each synthetic viewer's cached identity out of the next session.
        await page.evaluate(()=>{localStorage.clear();sessionStorage.clear()});
        await page.setViewportSize({width:1440,height:920});
        await page.goto(origin+(role==="student"?"/student/applications":`/${role}/applications/777`));
        const panel = page.getByRole("heading",{name:dict.apply.applicationDocuments,exact:true}).locator("..");
        await panel.getByText("Awaiting Payment",{exact:true}).waitFor();
        await panel.getByText(dict.apply.appDocLabel_app_fee_paid,{exact:true}).waitFor();
        await panel.getByText(dict.stageDocs.title,{exact:true}).waitFor();
        assert.doesNotMatch(await panel.innerText(),/stage[_ ]\d+|apply\.appDocLabel_/i);
        const toggle = panel.getByRole("button",{name:"Awaiting Payment",exact:true});
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-expanded"),"true");
        if (role==="staff") await panel.getByText("Example".repeat(15), {exact:true}).waitFor();
        else assert.equal(await panel.getByText("Example".repeat(15), {exact:true}).count(),0);
        for (const width of [1440,390]) {
          await page.setViewportSize({width,height:920});
          assert.equal(await panel.evaluate(node=>node.scrollWidth-node.clientWidth),0);
        }
        console.log("PIPELINE_PASS",lang,role);
      }
      assert.deepEqual(errors,[]);
      assert.deepEqual(writes,[]);
      console.log("PASS",lang,"four widths, reuse, cancel, upload type, required guard");
    } catch (error) {
      console.error(lang,errors.slice(0,3),writes.slice(0,3),(await page.locator("body").innerText()).slice(-480));
      throw error;
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
