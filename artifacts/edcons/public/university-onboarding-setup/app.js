(() => {
  const model = window.onboardingModel;
  const catalog = window.catalogOptions;
  const get = id => document.getElementById(id);
  const workspace = get("workspace");
  const sections = ["Documents", "University", "Programmes", "Admissions", "Review"];
  const icons = {
    upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
    file: '<path d="M14 3H6v18h12V7m-4-4v4h4M9 12h6m-6 4h6"/>',
    spark: '<path d="m12 2 2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2Zm7 13v6m-3-3h6"/>',
    school: '<path d="m3 9 9-5 9 5-9 5-9-5Zm4 3v5c0 2 10 2 10 0v-5m4-3v6"/>',
    check: '<path d="m5 12 5 5L20 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    clip: '<path d="M8 4h8m-8 0V2m8 2V2m-8 3H5v17h14V5h-3M8 11h8m-8 5h8"/>',
  };
  const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[key]}</svg>`;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const optionsFor = entries => entries.map(value => ({ code: value, label: value }));
  const terms = [{ code: "high_school", label: "High school diploma" }, { code: "bachelor", label: "Bachelor’s degree" }, { code: "master", label: "Master’s degree" }];
  const yesNo = optionsFor(["yes", "no"]);
  const labels = new Map(catalog.countries.map(row => [row.code, row.label]));
  const academicReports = model.academicExams.filter(row => row.report).map(row => ({ code: row.report, label: `${row.label} score report` }));
  const documentChoices = [...new Map([...catalog.documents, ...academicReports].map(row => [row.code, row])).values()]
    .map(row => ({ ...row, label: row.label || row.code.replaceAll("_", " ") })).sort((a, b) => a.label.localeCompare(b.label));
  const validationCatalog = { ...catalog, documents: documentChoices };
  const reportLabels = { mandatory: "Required", optional: "Optional", none: "No score report" };
  const examLabels = new Map([...catalog.languageExams, ...model.academicExams].map(row => [row.code, row.label]));
  const token = location.hash.slice(1);
  const draftPath = "/api/public/university-onboarding/setup-preview";
  let draft = structuredClone(model.example);
  let revision;
  let saving = false;
  let step = 0;
  let programKey = draft.programs[0]?.key;
  let admissionScope = draft.university.key;
  let files = [];
  let links = [];
  let pendingImport;
  let submitted = false;
  let message;
  let sequence = 100;
  const disclosure = new Set();

  const btn = (label, action, { icon: symbol = "", primary = false, small = false, data = "" } = {}) =>
    `<button type="button" class="button ${primary ? "primary" : ""} ${small ? "small" : ""}" data-action="${action}" ${data}>${symbol ? icon(symbol) : ""}${esc(label)}</button>`;
  const heading = (name, symbol, copy = "") =>
    `<div><div class="title">${icon(symbol)}<h2 id="stage-title" tabindex="-1">${esc(name)}</h2></div>${copy ? `<p class="subtle">${esc(copy)}</p>` : ""}</div>`;
  const note = (copy, type = "") => `<p class="notice ${type}">${icon(type === "ok" ? "check" : "spark")}<span>${esc(copy)}</span></p>`;
  function opts(choices, value, placeholder = "Select") {
    const items = [...choices];
    if (value && !items.some(row => row.code === value)) items.unshift({ code: value, label: value });
    return (placeholder ? `<option value="">${esc(placeholder)}</option>` : "") +
      items.map(item => `<option value="${esc(item.code)}" ${item.code === value ? "selected" : ""}>${esc(item.label)}</option>`).join("");
  }
  function field(scope, index, row, key, label, config = {}) {
    const { type = "text", choices, wide, placeholder, required, min, max, step: delta } = config;
    const attrs = `data-scope="${scope}" data-index="${index}" data-field="${key}"`;
    const value = row[key] ?? "";
    let input;
    if (choices) input = `<select ${attrs}>${opts(choices, value, placeholder)}</select>`;
    else if (type === "textarea") input = `<textarea ${attrs} maxlength="3000">${esc(value)}</textarea>`;
    else input = `<input ${attrs} type="${type}" value="${esc(value)}" ${min == null ? "" : `min="${min}"`} ${max == null ? "" : `max="${max}"`} ${delta ? `step="${delta}"` : ""} maxlength="500" autocomplete="off">`;
    return `<label class="field ${wide ? "wide" : ""}"><span>${esc(label)}${required ? ' <span class="req">*</span>' : ""}</span>${input}</label>`;
  }
  const grid = content => `<div class="form-grid">${content}</div>`;
  const accordion = (id, label, content) => `<details class="panel" data-section="${esc(id)}" ${disclosure.has(id) ? "open" : ""}><summary>${esc(label)}</summary>${content}</details>`;

  function renderDocuments() {
    const recent = files.map(file => `<li class="item"><span class="file-tag">${esc(file.name.split(".").at(-1).toUpperCase())}</span>
      <span class="file-name"><strong>${esc(file.name)}</strong><br><span class="subtle">${Math.ceil(file.size / 1024)} KB</span></span>
      <span class="pill">Uploaded</span></li>`);
    const linkRows = links.map((item, i) => `<li class="item"><span class="file-tag">LINK</span>
      <a class="file-name" href="${esc(item)}" target="_blank" rel="noopener noreferrer">${esc(item)}</a>
      ${btn("Remove", "remove-link", { small: true, data: `data-index="${i}" aria-label="Remove link ${i + 1}"` })}</li>`);
    return heading("Share your documents", "file", "Add your programme list, fees, admissions guide, brochures or draft agreement together.") +
      `<div class="drop" id="drop-zone"><div class="drop-icon">${icon("upload")}</div>
        <h3>Drag your files here or browse</h3>
        <p class="subtle">PDF, Excel, Word or images. Up to 8 files, 5 MB each.</p>
        <input id="document-files" type="file" accept=".pdf,.xlsx,.docx,.png,.jpg,.jpeg,.webp" multiple hidden>
        ${btn("Choose files", "choose-files", { icon: "upload", primary: true })}
      </div>` +
      (files.length + links.length ? `<ul class="item-list" aria-label="Added materials">${[...recent, ...linkRows].join("")}</ul>` : "") +
      accordion("material-links", "Add a website, brochure or video link", `<div class="tools">
          <label class="field"><span>Official link</span><input id="material-url" type="url" placeholder="https://" autocomplete="off"></label>
          ${btn("Add link", "add-link", { icon: "plus" })}
        </div>`) +
      note("The Find & Study team can use AI to read your PDFs and prepare field suggestions with page references. The team reviews each suggestion before approval.");
  }
  function renderUniversity() {
    const u = draft.university;
    const f = (key, label, config) => field("university", 0, u, key, label, config);
    const programmes = draft.intakes.map((row, index) => {
      const edit = (key, label, config) => field("intakes", index, row, key, label, config);
      return accordion(`intake:${row.key}`, `${row.termName || "New intake"} ${row.academicYear || ""}`, grid(
        edit("termName", "Intake name", { required: true }) + edit("academicYear", "Academic year", { type: "number", min: 2000, max: 2200 }) +
        edit("campusName", "Campus") + edit("sourceTimezone", "Time zone") +
        edit("applicationsOpenAt", "Applications open", { type: "date" }) + edit("applicationDeadlineAt", "Application deadline", { type: "date" }) +
        edit("classesStartOn", "Classes start", { type: "date" }) + edit("classesEndOn", "Classes end", { type: "date" }) +
        edit("sourceUrl", "Official calendar link", { type: "url" }) + edit("verifiedAt", "Verification date", { type: "date" })
      ) + `<div class="tools">${btn("Remove intake", "remove-intake", { small: true, data: `data-index="${index}"` })}</div>`);
    }).join("");
    return heading("University details", "school", "Enter the information you want students and the catalogue team to use.") +
      grid(f("name", "University name", { required: true }) + f("country", "Country", { required: true, choices: catalog.countries }) +
        f("city", "City") + f("universityType", "Institution type", { choices: optionsFor(catalog.universityTypes) }) +
        f("website", "Official website", { type: "url" }) + f("logoUrl", "Logo URL", { type: "url" }) +
        f("address", "Postal address", { wide: true }) + f("description", "Short introduction", { type: "textarea", wide: true })) +
      accordion("university-contact", "University contact", grid(f("contactPersonName", "Contact name") + f("contactPersonEmail", "Email", { type: "email" }) + f("contactPersonPhone", "Phone", { type: "tel" }))) +
      accordion("university-links", "Application, payments and resources", grid(f("documentsLink", "Admission documents URL", { type: "url" }) +
        f("currentFeeListLink", "Current fee list URL", { type: "url" }) + f("onlinePaymentUrl", "Official online payment URL", { type: "url" }) +
        f("initialDepositOptions", "Initial deposit payment options") + f("cricosLink", "CRICOS URL", { type: "url" }) +
        f("status", "Application status", { choices: optionsFor(["open", "closed", "suspended"]) }) +
        f("admissionProcess", "Application process", { type: "textarea", wide: true }))) +
      accordion("university-rankings", "Rankings and tax", grid([["ranking", "General ranking"], ["qsRanking", "QS"], ["timesRanking", "Times Higher Education"], ["shanghaiRanking", "Shanghai ARWU"],
        ["cwtsLeidenRanking", "CWTS Leiden"], ["taxPercent", "Tax rate (%)"]].map(([key, label]) => f(key, label, { type: "number", min: 0 })).join("") +
        f("taxType", "Tax type") + f("isActive", "Catalogue active", { choices: yesNo }))) +
      `<div><div class="section-head"><div><h3>University intake calendar</h3><p class="subtle">Add each term once. Programmes use this calendar unless an exception applies.</p></div>
      ${btn("Add intake", "add-intake", { icon: "plus", small: true })}</div><div class="intake-list">${programmes || '<p class="subtle">No intakes entered.</p>'}</div></div>`;
  }

  function renderProgrammes() {
    const index = draft.programs.findIndex(row => row.key === programKey);
    const p = draft.programs[index];
    const f = (key, label, config) => field("programs", index, p, key, label, config);
    const requiredDocs = p ? draft.documents.map((row, i) => ({ row, index: i })).filter(({ row }) => row.programKey === p.key) : [];
    const docs = requiredDocs.map(({ row, index: i }) => grid(
      field("documents", i, row, "documentType", "Document", { choices: documentChoices }) +
      field("documents", i, row, "requirement", "Requirement", { choices: optionsFor(["mandatory", "optional"]) })
    ) + `<div class="tools">${btn("Remove requirement", "remove-document", { small: true, data: `data-index="${i}"` })}</div>`).join("");
    return heading("Programme catalogue", "clip", "Add programmes individually or import the catalogue workbook from Review.") +
      `<div class="tools"><label class="field"><span>Programme</span><select id="program-picker">${opts(draft.programs.map(row => ({
        code: row.key, label: row.name || "Untitled programme",
      })), programKey, p ? "" : "No programmes yet")}</select></label>${btn("Add programme", "add-program", { icon: "plus", primary: true })}</div>` +
      (p ? grid(f("name", "Programme name", { required: true }) + f("degree", "Degree", { choices: optionsFor(catalog.degrees), required: true }) +
        f("language", "Teaching language", { choices: optionsFor(catalog.languages), required: true }) + f("duration", "Duration", { required: true }) +
        f("field", "Field of study") + f("quota", "Quota", { type: "number", min: 1 }) +
        f("isActive", "Programme active", { choices: yesNo }) +
        f("description", "Programme description", { wide: true, type: "textarea" })) +
        accordion("program-fees", "Tuition, fees and refunds", grid(
          f("currency", "Currency", { choices: optionsFor(catalog.currencies) }) + f("feeType", "Fee period or type", { choices: optionsFor(catalog.feeTypes) }) +
          [["tuitionFee", "List tuition"], ["discountedFee", "Discounted tuition"], ["scholarship", "Scholarship amount"], ["applicationFee", "Application fee"],
            ["enrollmentFee", "Enrolment fee"], ["depositFee", "Deposit"], ["adaptationFee", "Adaptation fee"], ["advancedFee", "Advanced fee"],
            ["serviceFeeAmount", "Service fee"], ["languageFee", "Language course fee"]]
            .map(([key, label]) => f(key, label, { type: "number", min: 0, step: ".01" })).join("") +
          f("priceValidFrom", "Prices valid from", { type: "date" }) + f("priceValidUntil", "Prices valid until", { type: "date" }) +
          f("refundProcess", "Refund conditions and process", { type: "textarea", wide: true }))) +
        accordion("program-dates", "Programme calendar exceptions", grid(
          f("intakeOverrideKey", "Use a specific university intake", { choices: draft.intakes.map(row => ({ code: row.key, label: `${row.termName} ${row.academicYear}` })), placeholder: "Use university calendar" }) +
          f("applicationsOpenOverrideAt", "Different application open date", { type: "date" }) +
          f("applicationDeadlineOverrideAt", "Different application deadline", { type: "date" }) +
          f("classesStartOverrideOn", "Different class start date", { type: "date" }) +
          f("classesEndOverrideOn", "Different class end date", { type: "date" }))) +
        accordion("program-docs", "Documents required from students", `<div class="stack">${docs}${btn("Add document requirement", "add-document", { small: true, icon: "plus" })}</div>`) +
        `<div class="tools">${btn("Remove programme", "remove-program", { small: true })}</div>` : "");
  }

  function countryControls(fieldKey, label) {
    const selected = model.codesFrom(draft.university[fieldKey]);
    return `<div class="panel" data-country-panel="${fieldKey}"><h3>${label}</h3>
      <div class="chips country-chips">${selected.map(code => `<button type="button" class="chip" data-action="remove-country" data-field="${fieldKey}" data-code="${esc(code)}" aria-label="Remove ${esc(labels.get(code) ?? code)}">${esc(labels.get(code) ?? code)} ×</button>`).join("")}</div>
      <label class="field"><span>Search ${label.toLowerCase()}</span><input type="search" data-country-search autocomplete="off" placeholder="Search by country name or code"></label>
      <div class="country-options"></div></div>`;
  }
  function renderCountries(panel) {
    const fieldKey = panel.dataset.countryPanel;
    const query = panel.querySelector("[data-country-search]").value.trim().toLocaleLowerCase();
    const selected = new Set(model.codesFrom(draft.university[fieldKey]));
    const found = catalog.countries.filter(item => `${item.label} ${item.code}`.toLocaleLowerCase().includes(query));
    panel.querySelector(".country-options").innerHTML = found.map(item => `<label><input type="checkbox" data-country="${esc(item.code)}" ${selected.has(item.code) ? "checked" : ""}> ${esc(item.label)}</label>`).join("") ||
      '<p class="subtle">No countries match this search.</p>';
  }
  function examRows(owner, kind) {
    const list = draft.exams.map((row, index) => ({ row, index })).filter(({ row }) => row.kind === kind && row.scope === owner.key);
    const choices = kind === "language" ? catalog.languageExams : model.academicExams;
    return list.map(({ row, index }) => {
      const e = (key, label, config) => field("exams", index, row, key, label, config);
      const selected = kind === "language" ? choices.find(choice => choice.code === row.exam) : null;
      return `<div class="panel">` + grid(
        e("exam", kind === "language" ? "Language exam" : "Academic exam", { choices }) +
        (row.exam === "OTHER" || kind === "academic" && row.exam && !choices.some(item => item.code === row.exam)
          ? e("exam", "Custom exam name") : "") +
        e("minimumScore", "Minimum score", { type: "number", min: selected?.min ?? 0, max: selected?.max, step: selected?.step ?? "any" }) +
        (kind === "academic" ? e("scoreScale", "Score scale or section") : "") +
        e("reportRequirement", "Score report upload", { choices: Object.entries(reportLabels).map(([code, label]) => ({ code, label })) }) +
        e("sourceUrl", "Official exam requirement URL", { type: "url" })
      ) + btn("Remove exam", "remove-exam", { small: true, data: `data-index="${index}"` }) + "</div>";
    }).join("");
  }
  function renderAdmissions() {
    const index = draft.programs.findIndex(row => row.key === admissionScope);
    const scope = index < 0 ? "university" : "programs";
    const isUniversity = scope === "university";
    const owner = isUniversity ? draft.university : draft.programs[index];
    const f = (key, label, config) => field(scope, index, owner, key, label, config);
    const prefix = base => isUniversity ? "default" + base[0].toUpperCase() + base.slice(1) : base;
    const acadModes = [{ code: "unknown", label: "To be confirmed" }, { code: "none", label: "No academic exam required" }, { code: "required", label: "Academic exams required" }];
    if (!isUniversity) acadModes.unshift({ code: "inherit", label: "Use university requirements" });
    const mode = owner.academicExamPolicy || (isUniversity ? "unknown" : "inherit");
    return heading("Admission requirements", "school", "Set the university’s usual rules once. Open a programme when it has different requirements.") +
      `<label class="field"><span>Applies to</span><select id="admission-scope">${opts([
        { code: draft.university.key, label: "University defaults" },
        ...draft.programs.map(row => ({ code: row.key, label: row.name || "Untitled programme" })),
      ], owner.key, "")}</select></label>` +
      (isUniversity ? accordion("nationalities", "Nationality policy", `<div class="stack">` + grid(f("nationalityPolicy", "Nationality policy",
        { choices: [{ code: "unknown", label: "To be confirmed" }, { code: "open", label: "Open to all, subject to exclusions" }, { code: "restricted", label: "Only selected nationalities" }] })) +
        (owner.nationalityPolicy === "restricted" ? countryControls("acceptedNationalityCodes", "Accepted nationalities") : "") +
        countryControls("excludedNationalityCodes", "Excluded nationalities") + "</div>") : "") +
      accordion("qualifications", "Diploma, grades and evidence", grid(f(prefix("requiredEducationLevel"), "Required previous diploma", { choices: terms }) +
        f(prefix("minGradeValue"), "Minimum grade", { type: "number", min: 0, step: ".01" }) +
        f(prefix("gradeScale"), "Grading system", { choices: optionsFor(catalog.grading) }) +
        f(prefix("conditionalAdmission"), "Conditional language admission", { choices: yesNo }) +
        f("admissionSourceUrl", "Official requirements URL", { type: "url" }) +
        f("admissionVerifiedAt", "Verified on", { type: "date" }) + f("admissionValidUntil", "Valid until", { type: "date" }) +
        (!isUniversity ? f("requirements", "Additional admission requirements", { type: "textarea", wide: true }) : ""))) +
      accordion("language-exams", "Language exams", `<div class="stack">${examRows(owner, "language")}
        <div>${btn("Add language exam", "add-exam", { icon: "plus", small: true, data: 'data-kind="language"' })}</div></div>`) +
      accordion("academic-exams", "Academic exams", `<div class="stack">` +
        grid(f("academicExamPolicy", "Academic exam policy", { choices: acadModes, placeholder: "" }) +
          (mode === "required" ? f("academicExamCombination", "If several are listed", { choices: [
            { code: "any", label: "Any one is enough" }, { code: "all", label: "All are required" },
          ] }) : "")) +
        (mode === "required" ? examRows(owner, "academic") +
          `<div>${btn("Add academic exam", "add-exam", { icon: "plus", small: true, data: 'data-kind="academic"' })}</div>` : "") + "</div>");
  }

  function diffDescription(next) {
    const changes = [];
    const details = [];
    for (const tab of model.tabs) {
      const before = model.rowsAsValues(draft, tab);
      const after = model.rowsAsValues(next, tab);
      const identityWidth = tab.key === "exams" ? 3 : tab.key === "documents" ? 2 : 1;
      const ids = row => JSON.stringify(row.slice(0, identityWidth).map(String));
      const byId = new Map(before.slice(1).map(row => [ids(row), row]));
      let edited = 0;
      let added = 0;
      for (const row of after.slice(1)) {
        const original = byId.get(ids(row));
        if (!original) added++;
        else {
          const differences = tab.columns.flatMap((column, i) => String(row[i]) !== String(original[i])
            ? [{ sheet: tab.name, record: row.slice(0, identityWidth).join(" / "), column, original: original[i], proposed: row[i] }]
            : []);
          if (differences.length) {
            edited++;
            details.push(...differences);
          }
        }
        byId.delete(ids(row));
      }
      changes.push({ sheet: tab.name, added, edited, removed: byId.size });
    }
    return { changes, details };
  }
  function renderReview() {
    const issues = model.problems(draft, validationCatalog);
    const changes = pendingImport?.changes;
    const details = pendingImport?.details;
    return heading(submitted ? "Draft ready for review" : "Review the catalogue", "check",
      "Check the university profile, programmes and requirements before handing the draft to your team.") +
      `<div class="panel stack"><div><h3>Excel workbook</h3>
      <p class="subtle">Edit university rules, programmes, intakes and exams in Excel. Review imported edits before applying them to this draft.</p></div>
      <div class="tools"><a class="button small" href="onboarding-example.xlsx" download>Download example workbook</a>
      ${btn("Download current draft", "export-excel", { small: true })}
      ${btn("Import Excel", "choose-excel", { small: true, icon: "upload" })}
      <input type="file" id="excel-file" accept=".xlsx" hidden></div></div>` +
      (pendingImport ? `<div class="panel stack"><h3>Check imported changes</h3>
        <div class="table-wrap"><table><thead><tr><th>Worksheet</th><th>Added</th><th>Edited</th><th>Removed</th></tr></thead>
        <tbody>${changes.map(row => `<tr><td>${row.sheet}</td><td>${row.added}</td><td>${row.edited}</td><td>${row.removed}</td></tr>`).join("")}</tbody></table></div>
        ${details.length ? `<div><h3>Edited values</h3><div class="table-wrap"><table><thead><tr><th>Record and field</th><th>Current</th><th>Imported</th></tr></thead>
          <tbody>${details.slice(0, 12).map(row => `<tr><td>${esc(row.sheet)} · ${esc(row.record)}<br><strong>${esc(row.column)}</strong></td><td>${esc(row.original) || "—"}</td><td>${esc(row.proposed) || "—"}</td></tr>`).join("")}</tbody></table></div>
          ${details.length > 12 ? `<p class="subtle">Showing 12 of ${details.length} edited values.</p>` : ""}</div>` : ""}
        ${pendingImport.problems.length ? note(pendingImport.problems.join(" "), "warn") : ""}
        <div class="tools">${btn("Apply to draft", "apply-excel", { primary: true })}${btn("Cancel import", "cancel-excel")}</div>
      </div>` : "") +
      `<div class="table-wrap"><table><thead><tr><th>Programme</th><th>Degree and language</th><th>Intake</th><th>Academic exams</th></tr></thead>
        <tbody>${draft.programs.map(row => `<tr><td>${esc(row.name || "Untitled")}</td><td>${esc([row.degree, row.language].filter(Boolean).join(" · ") || "—")}</td>
        <td>${esc(draft.intakes.find(item => item.key === row.intakeOverrideKey)?.termName || "University calendar")}</td>
        <td>${esc(draft.exams.filter(exam => exam.scope === row.key && exam.kind === "academic").map(exam => examLabels.get(exam.exam) ?? exam.exam).join(", ") || "—")}</td></tr>`).join("")}</tbody></table></div>` +
      (issues.length ? `<div class="notice warn"><div><strong>Before review</strong><ul>${issues.map(issue => `<li>${esc(issue)}</li>`).join("")}</ul></div></div>` : "");
  }

  function renderReadiness() {
    const programmeReady = draft.programs.length > 0 && draft.programs.every(row => row.name && row.degree && row.language && row.duration);
    const flags = [!!draft.university.name && labels.has(draft.university.country), programmeReady, draft.intakes.length > 0, model.problems(draft, validationCatalog).length === 0];
    const statuses = [["Documents", String(files.length + links.length)], ["University", flags[0] ? "Entered" : "To complete"],
      ["Programmes", String(draft.programs.length)], ["Common intakes", String(draft.intakes.length)],
      ["Admission rules", String(draft.exams.length) + " exams"]];
    const complete = flags.filter(Boolean).length;
    get("readiness").innerHTML = `<div class="section-head"><div><h2 id="readiness-title">Catalogue readiness</h2><p class="subtle">Draft checklist</p></div>
      <span class="count" aria-label="${complete} of 4 checks">${complete}/4</span></div><progress value="${complete}" max="4" aria-label="Draft checks passed"></progress>
      <dl>${statuses.map(([key, value]) => `<div class="item"><dt>${key}</dt><dd><span class="pill">${value}</span></dd></div>`).join("")}</dl>
      ${note("The university calendar and general admission rules can be entered once and shared across programmes.")}`;
  }
  const renderers = [renderDocuments, renderUniversity, renderProgrammes, renderAdmissions, renderReview];
  function render({ focus = false } = {}) {
    get("hero-school").textContent = draft.university.name || "University information";
    get("steps").innerHTML = sections.map((title, index) => `<li><button type="button" data-action="navigate" data-step="${index}" ${step === index ? 'aria-current="step"' : ""}>
      <span class="number" aria-hidden="true">${index + 1}</span>${title}</button></li>`).join("");
    const next = step < 4 ? btn(`Continue to ${sections[step + 1].toLowerCase()}`, "next", { primary: true, icon: "arrow" })
      : submitted ? "" : btn("Send for review", "submit", { primary: true, icon: "arrow" });
    workspace.innerHTML = `<div class="body stack">${renderers[step]()}<div id="news" role="status" ${message ? "" : "hidden"}>${message ? note(message.text, message.type) : ""}</div></div>
      <div class="actions">${step > 0 ? btn("Back", "back") : ""}<div class="next tools">${btn("Save test draft", "save-draft")}${next}</div></div>`;
    workspace.querySelectorAll("[data-country-panel]").forEach(renderCountries);
    renderReadiness();
    if (focus) get("stage-title").focus();
  }
  function move(index) {
    step = index;
    message = null;
    render({ focus: true });
  }
  function inform(text, type = "ok") { message = { text, type }; render(); }
  async function requestDraft(payload) {
    const response = await fetch(draftPath, {
      method: payload ? "PATCH" : "GET",
      credentials: "omit",
      cache: "no-store",
      headers: { "X-University-Onboarding-Token": token, ...(payload ? { "Content-Type": "application/json" } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (response.status === 409) throw Error("This test draft changed in another tab. Reload before editing it.");
    if (response.status === 400) throw Error("The test draft has an invalid field or exceeds the import limit.");
    if (!response.ok) throw Error("This test invitation is unavailable or has expired.");
    return response.json();
  }

  async function saveDraft(next, source, text) {
    if (saving) return false;
    saving = true;
    workspace.inert = true;
    try {
      const saved = await requestDraft({ revision, source, draft: next });
      revision = saved.revision;
      draft = next;
      message = { text, type: "ok" };
      return true;
    } catch (error) {
      message = { text: error.message, type: "warn" };
      return false;
    } finally {
      workspace.inert = false;
      saving = false;
    }
  }
  async function addFiles(selected) {
    if (saving || !selected?.length) return;
    const queue = Array.from(selected);
    if (queue.length > 8) return inform("Choose up to 8 files at a time.", "warn");
    saving = true;
    inform("Uploading documents…");
    workspace.inert = true;
    const failed = [];
    let added = 0;
    try {
      for (const file of queue) {
        if (!file.size || file.size > 5 * 1024 * 1024 || !/\.(pdf|xlsx|docx|png|jpe?g|webp)$/i.test(file.name)) {
          failed.push(file.name);
          continue;
        }
        const response = await fetch(`${draftPath}/documents`, {
          method: "PUT", credentials: "omit", cache: "no-store", body: file,
          headers: { "Content-Type": "application/octet-stream", "X-University-Onboarding-Token": token,
            "X-Onboarding-Filename": encodeURIComponent(file.name), "X-Onboarding-Revision": String(revision) },
        });
        const payload = await response.json().catch(() => null);
        if (payload?.code === "ONBOARDING_DOCUMENT_LIMIT") throw Error("This draft already has 8 documents.");
        if (response.status === 409) throw Error("The draft changed in another tab. Reload it before uploading again.");
        if (response.status === 429) throw Error("Upload limit reached. Please wait before trying again.");
        if (!response.ok) {
          failed.push(file.name);
          continue;
        }
        revision = payload.revision;
        if (!payload.duplicate) {
          files.push(payload.document);
          added++;
        }
      }
      const outcome = added ? `Uploaded ${added} ${added === 1 ? "document" : "documents"}.` : "No new documents uploaded.";
      inform(failed.length ? `${outcome} Check these files: ${failed.join(", ")}.` : outcome, failed.length ? "warn" : "ok");
    } catch (error) {
      inform(error.message, "warn");
    } finally {
      workspace.inert = false;
      saving = false;
    }
  }
  async function parseExcel(file) {
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024 || !/\.xlsx$/i.test(file.name)) throw Error("Choose an .xlsx workbook smaller than 5 MB.");
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      const next = model.importRows(workbook, XLSX);
      const issues = model.problems(next, validationCatalog);
      pendingImport = { next, problems: issues, ...diffDescription(next) };
      message = null;
      render();
    } catch (error) {
      pendingImport = undefined;
      inform(error.message, "warn");
    }
  }
  function exportDraft() {
    const workbook = XLSX.utils.book_new();
    for (const tab of model.tabs) {
      const sheet = XLSX.utils.aoa_to_sheet(model.rowsAsValues(draft, tab));
      sheet["!cols"] = tab.columns.map(key => ({ wch: Math.max(14, Math.min(key.length + 3, 32)) }));
      XLSX.utils.book_append_sheet(workbook, sheet, tab.name);
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(model.instructions), "Instructions");
    XLSX.writeFile(workbook, "onboarding-draft.xlsx", { compression: true });
  }
  const actions = {
    navigate: node => move(Number(node.dataset.step)),
    next: () => move(step + 1),
    back: () => move(step - 1),
    "choose-files": () => get("document-files").click(),
    "choose-excel": () => get("excel-file").click(),
    "export-excel": exportDraft,
    "remove-link": node => { links.splice(Number(node.dataset.index), 1); render(); },
    "add-link": () => {
      const url = get("material-url").value.trim();
      if (!model.isHttps(url)) return inform("Enter an HTTPS link.", "warn");
      if (!links.includes(url)) links.push(url);
      inform("Link added.");
    },
    "add-intake": () => {
      const key = `TERM-${++sequence}`;
      draft.intakes.push({ key, universityKey: draft.university.key, termName: "", academicYear: 2027 });
      disclosure.add(`intake:${key}`);
      render();
    },
    "remove-intake": node => {
      const [removed] = draft.intakes.splice(Number(node.dataset.index), 1);
      draft.programs.forEach(row => { if (row.intakeOverrideKey === removed.key) row.intakeOverrideKey = ""; });
      render();
    },
    "add-program": () => {
      programKey = `PR-${++sequence}`;
      draft.programs.push({ key: programKey, universityKey: draft.university.key, name: "", isActive: "yes", academicExamPolicy: "inherit" });
      render();
      workspace.querySelector('[data-scope="programs"][data-field="name"]').focus();
    },
    "remove-program": () => {
      draft.programs = draft.programs.filter(row => row.key !== programKey);
      draft.documents = draft.documents.filter(row => row.programKey !== programKey);
      draft.exams = draft.exams.filter(row => row.scope !== programKey);
      if (admissionScope === programKey) admissionScope = draft.university.key;
      programKey = draft.programs[0]?.key;
      render();
    },
    "remove-country": node => {
      const key = node.dataset.field;
      draft.university[key] = model.codesFrom(draft.university[key]).filter(code => code !== node.dataset.code).join(", ");
      render();
    },
    "add-exam": node => {
      draft.exams.push({ scope: admissionScope, kind: node.dataset.kind, exam: "", minimumScore: "", scoreScale: "", reportRequirement: "none" });
      render();
    },
    "remove-exam": node => { draft.exams.splice(Number(node.dataset.index), 1); render(); },
    "add-document": () => { draft.documents.push({ programKey, documentType: "", requirement: "mandatory" }); render(); },
    "remove-document": node => { draft.documents.splice(Number(node.dataset.index), 1); render(); },
    "cancel-excel": () => { pendingImport = undefined; render(); },
    "apply-excel": async () => {
      if (!pendingImport || saving) return;
      const saved = await saveDraft(pendingImport.next, "excel", "Workbook saved to the staging test draft.");
      if (saved) {
        pendingImport = undefined;
        programKey = draft.programs[0]?.key;
        admissionScope = draft.university.key;
        submitted = false;
      }
      render();
    },
    "save-draft": async () => {
      await saveDraft(draft, "manual", "Staging test draft saved.");
      render();
    },
    submit: async () => {
      const issues = model.problems(draft, validationCatalog);
      if (issues.length) return inform("Complete the items listed before sending the draft for review.", "warn");
      submitted = await saveDraft(draft, "manual", "The staging draft is ready to review.");
      render();
    },
  };
  document.addEventListener("click", event => {
    if (saving) return;
    const target = event.target.closest("[data-action]");
    if (target) actions[target.dataset.action]?.(target);
  });
  workspace.addEventListener("toggle", event => {
    const key = event.target.dataset.section;
    if (!key) return;
    if (event.target.open) disclosure.add(key);
    else disclosure.delete(key);
  }, true);
  workspace.addEventListener("input", event => {
    const node = event.target;
    if (node.matches("[data-country-search]")) return renderCountries(node.closest("[data-country-panel]"));
    if (!node.dataset.scope) return;
    const { scope, index, field: key } = node.dataset;
    const row = scope === "university" ? draft.university : draft[scope][Number(index)];
    if (!row) return;
    row[key] = node.value;
    if (key === "name" && scope === "university") get("hero-school").textContent = node.value || "University information";
    submitted = false;
    renderReadiness();
  });
  workspace.addEventListener("change", event => {
    const node = event.target;
    if (node.id === "document-files") return void addFiles(node.files);
    if (node.id === "excel-file") return void parseExcel(node.files?.[0]);
    if (node.id === "program-picker") { programKey = node.value; return render(); }
    if (node.id === "admission-scope") { admissionScope = node.value; return render(); }
    if (node.dataset.country) {
      const panel = node.closest("[data-country-panel]");
      const key = panel.dataset.countryPanel;
      const code = node.dataset.country;
      const selected = new Set(model.codesFrom(draft.university[key]));
      if (node.checked) selected.add(code);
      else selected.delete(code);
      draft.university[key] = [...selected].sort().join(", ");
      const term = panel.querySelector("[data-country-search]").value;
      render();
      const next = workspace.querySelector(`[data-country-panel="${key}"]`);
      next.querySelector("[data-country-search]").value = term;
      renderCountries(next);
      next.querySelector(`[data-country="${code}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (node.dataset.field === "nationalityPolicy") {
      if (node.value !== "restricted") draft.university.acceptedNationalityCodes = "";
      render();
    }
    if (node.dataset.field === "academicExamPolicy") {
      const owner = node.dataset.scope === "university" ? draft.university : draft.programs[Number(node.dataset.index)];
      if (node.value !== "required") {
        draft.exams = draft.exams.filter(row => row.scope !== owner.key || row.kind !== "academic");
        owner.academicExamCombination = "";
      }
      render();
    }
    if (node.dataset.field === "exam" && node.tagName === "SELECT") render();
  });
  for (const name of ["dragover", "dragleave", "drop"]) workspace.addEventListener(name, event => {
    const drop = event.target.closest("#drop-zone");
    if (!drop) return;
    event.preventDefault();
    drop.classList.toggle("drag", name === "dragover");
    if (name === "drop") void addFiles(event.dataTransfer.files);
  });

  disclosure.add("nationalities");
  disclosure.add("academic-exams");
  async function open() {
    try {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error("Open this form using the staging test invitation link.");
      const record = await requestDraft(null);
      revision = record.revision;
      files = record.documents;
      if (record.draft) draft = record.draft;
      else draft.university.name = record.university;
      programKey = draft.programs[0]?.key;
      admissionScope = draft.university.key;
      render();
    } catch (error) {
      workspace.innerHTML = `<div class="body"><p role="alert">${esc(error.message)}</p></div>`;
      get("readiness").hidden = true;
    }
  }
  void open();
})();
