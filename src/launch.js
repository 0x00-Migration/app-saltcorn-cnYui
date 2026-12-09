// Saltcorn uses server-rendered links and POST/redirect/GET forms. Keep the
// active Dopame window and its private backend alive across those requests,
// while exposing Boss AI actions and Dopame quick-build enhancements.
export async function launch() {
  const acdeImport = (id) => import(id);
  const loaded = new Set();
  let bootReady = false;
  let bootPromise = null;

  function report(error) {
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = error.message;
    document.body.prepend(message);
  }

  function extractCsrf(doc) {
    const input = doc.querySelector('input[name="_csrf"]');
    if (input?.value) return input.value;
    const meta = doc.querySelector('meta[name="csrf-token"]');
    if (meta?.content) return meta.content;
    return "";
  }

  async function waitReady(call) {
    let step = 0;
    while (true) {
      if (call?.signal?.aborted) throw Error("Action cancelled");
      const state = await (await fetch("/_dopame/ready", { cache: "no-store" })).json();
      const statusEl = document.querySelector('[role="status"]');
      if (statusEl && !bootReady) statusEl.textContent = state.status;
      if (state.failure) throw Error(state.status || "Saltcorn failed to start");
      if (state.ready) break;
      if (call?.progress) call.progress(Math.min(0.8, 0.1 + step * 0.05), state.status || "Starting Saltcorn");
      step += 1;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (bootPromise) await bootPromise;
  }

  async function scFetch(path, values = null) {
    const headers = { Accept: "text/html", "x-dopame-document": "upstream" };
    const options = { credentials: "include", cache: "no-store", headers };
    if (values !== null) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      options.method = "POST";
      options.body = new URLSearchParams(values).toString();
    }
    const response = await fetch(path, options);
    const text = await response.text();
    if (!response.ok) {
      const clean = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(-240);
      throw Error(`${path}: HTTP ${response.status} ${clean}`);
    }
    const doc = new DOMParser().parseFromString(text, "text/html");
    const finalUrl = new URL(response.url || path, location.href);
    return {
      url: finalUrl.pathname + finalUrl.search,
      text,
      doc,
      csrf: extractCsrf(doc),
    };
  }

  async function listTablesApi() {
    const { doc } = await scFetch("/table");
    const seen = new Map();
    for (const a of doc.querySelectorAll('a[href^="/table/"]')) {
      const href = a.getAttribute("href") || "";
      const match = href.match(/^\/table\/(\d+)$/);
      if (!match) continue;
      const id = Number(match[1]);
      const name = (a.textContent || "").trim();
      if (name && !seen.has(id)) seen.set(id, { id, name, url: `/table/${id}` });
    }
    return [...seen.values()];
  }

  async function resolveTable(tableId, tableName) {
    if (tableId) return { id: Number(tableId), name: tableName || "" };
    const tables = await listTablesApi();
    const needle = String(tableName || "").trim().toLowerCase();
    const found = tables.find((t) => t.name.toLowerCase() === needle);
    if (!found) throw Error(`Table "${tableName}" not found`);
    return found;
  }

  async function addFieldApi(tableId, field) {
    const { csrf } = await scFetch("/field/new/" + tableId);
    if (!csrf) throw Error("Could not read CSRF token; ensure administrator is signed in");
    const ctx = {
      table_id: Number(tableId),
      name: String(field.name).trim(),
      label: String(field.label || field.name).trim(),
      type: String(field.type || "String").trim(),
      required: Boolean(field.required),
    };
    await scFetch("/field/", {
      _csrf: csrf,
      stepName: "Attributes",
      contextEnc: JSON.stringify(ctx),
    });
    return ctx.name;
  }

  async function createTableApi(name, fields = []) {
    const tableName = String(name || "").trim();
    if (!tableName) throw Error("Table name is required");
    const { csrf } = await scFetch("/table/new");
    if (!csrf) throw Error("Could not read CSRF token; ensure administrator is signed in");
    const created = await scFetch("/table/", { _csrf: csrf, name: tableName });
    const match = created.url.match(/\/table\/(\d+)/);
    let tid = match ? Number(match[1]) : null;
    if (!tid) {
      const tables = await listTablesApi();
      tid = tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase())?.id || null;
    }
    if (!tid) throw Error("Table created but could not resolve its numeric ID");
    const fieldsAdded = [];
    for (const f of fields || []) {
      if (f?.name) fieldsAdded.push(await addFieldApi(tid, f));
    }
    return { id: tid, name: tableName, fieldsAdded, url: `/table/${tid}` };
  }

  async function readTableFieldsApi(tableId) {
    const { doc } = await scFetch(`/table/${tableId}`);
    const names = [];
    for (const tr of doc.querySelectorAll("table tbody tr")) {
      const cells = [...tr.querySelectorAll("td")].map((td) => (td.textContent || "").trim());
      if (cells.length >= 2) {
        const candidate = cells[1] || cells[0];
        if (candidate && candidate !== "id" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate) && !names.includes(candidate)) {
          names.push(candidate);
        }
      }
    }
    return names;
  }

  async function createCrudPageApi({ tableName, listViewName, editViewName, pageName }) {
    const table = await resolveTable(null, tableName);
    const fieldNames = await readTableFieldsApi(table.id);
    if (!fieldNames.length) throw Error(`Table "${table.name}" has no custom fields yet`);
    const listName = String(listViewName || `${table.name}List`).trim();
    const editName = String(editViewName || `New${table.name}`).trim();
    const pgName = String(pageName || `${table.name}Desk`).trim();

    for (const [tmpl, vname] of [["List", listName], ["Edit", editName]]) {
      const { csrf } = await scFetch("/viewedit/new");
      const saved = await scFetch("/viewedit/save", {
        _csrf: csrf,
        viewtemplate: tmpl,
        table_name: table.name,
        name: vname,
        min_role: "1",
      });
      const cfgPage = await scFetch(saved.url);
      const cols = fieldNames.map((n) => ({ type: "Field", field_name: n }));
      const ctx = { table_id: table.id, viewname: vname, columns: cols };
      let values;
      if (tmpl === "List") {
        ctx.default_state = {};
        values = { stepName: "Options", _row_click_type: "Nothing", _cell_valign: "Middle" };
      } else {
        for (const c of cols) c.fieldview = "edit";
        cols.push({
          type: "Action",
          rndid: "save01",
          minRole: 1,
          action_name: "Save",
          action_style: "btn-primary",
        });
        ctx.layout = { above: cols.map((c) => ({ ...c, type: c.type.toLowerCase() })) };
        values = { stepName: "Edit options", destination_type: "View", view_when_done: listName };
      }
      await scFetch("/viewedit/config/" + encodeURIComponent(vname), {
        _csrf: cfgPage.csrf,
        ...values,
        contextEnc: JSON.stringify(ctx),
      });
    }

    const newPage = await scFetch("/pageedit/new");
    const props = { name: pgName, title: pgName, description: `${table.name} workspace`, min_role: "1" };
    const editPage = await scFetch("/pageedit/edit-properties", { _csrf: newPage.csrf, ...props });
    const layout = {
      above: [editName, listName].map((v) => ({ type: "view", view: v, name: v, state: "fixed" })),
    };
    await scFetch("/pageedit/edit/" + encodeURIComponent(pgName), {
      _csrf: editPage.csrf,
      stepName: "Layout",
      contextEnc: JSON.stringify(props),
      columns: "[]",
      layout: JSON.stringify(layout),
    });
    return {
      tableName: table.name,
      listViewName: listName,
      editViewName: editName,
      pageName: pgName,
      url: `/page/${encodeURIComponent(pgName)}`,
    };
  }

  async function exportTableCsvApi(tableName) {
    const cleanName = String(tableName || "").trim();
    if (!cleanName) throw Error("tableName is required");
    const response = await fetch("/table/download/" + encodeURIComponent(cleanName), {
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) throw Error(`Export CSV failed for ${cleanName}: HTTP ${response.status}`);
    const csv = await response.text();
    const lines = csv.trim() ? csv.trim().split(/\r?\n/) : [];
    return { tableName: cleanName, csv, rowCount: Math.max(0, lines.length - 1) };
  }

  function installDopameToolkit() {
    if (document.getElementById("dopame-saltcorn-bar")) return;
    const isAuth = /^\/auth\//.test(location.pathname);
    if (isAuth) return;

    const bar = document.createElement("div");
    bar.id = "dopame-saltcorn-bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Dopame Saltcorn 工具栏");
    bar.style.cssText =
      "position:fixed;right:16px;bottom:12px;z-index:1050;display:flex;gap:6px;align-items:center;" +
      "padding:5px 8px;border-radius:8px;border:1px solid rgba(128,128,128,.35);" +
      "background:rgba(255,255,255,.95);color:#1f2328;box-shadow:0 4px 16px rgba(0,0,0,.14);" +
      "font:12px/1.3 system-ui,sans-serif;";
    const btnCss =
      "padding:4px 8px;border-radius:6px;border:1px solid rgba(128,128,128,.35);" +
      "background:#fff;color:#1f2328;cursor:pointer;font-size:12px;";

    const wizardBtn = document.createElement("button");
    wizardBtn.type = "button";
    wizardBtn.textContent = "快捷建表";
    wizardBtn.setAttribute("aria-label", "打开快捷建表与字段向导");
    wizardBtn.style.cssText = btnCss;

    const crudBtn = document.createElement("button");
    crudBtn.type = "button";
    crudBtn.textContent = "生成工作台";
    crudBtn.setAttribute("aria-label", "为当前数据表一键生成录入与列表组合页");
    crudBtn.style.cssText = btnCss;

    const csvBtn = document.createElement("button");
    csvBtn.type = "button";
    csvBtn.textContent = "导出 CSV";
    csvBtn.setAttribute("aria-label", "导出当前数据表为 CSV 文件");
    csvBtn.style.cssText = btnCss;

    const newWinBtn = document.createElement("button");
    newWinBtn.type = "button";
    newWinBtn.textContent = "新窗口打开";
    newWinBtn.setAttribute("aria-label", "在新的 Dopame 窗口打开当前 Saltcorn 页面");
    newWinBtn.style.cssText = btnCss;
    newWinBtn.onclick = async () => {
      try {
        const { open } = await acdeImport("acde:open");
        await open("saltcorn", { kind: "open-path", path: location.pathname + location.search }, { newWindow: true });
      } catch (e) {
        report(e);
      }
    };

    const panel = document.createElement("aside");
    panel.id = "dopame-saltcorn-wizard";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "快捷建表向导");
    panel.hidden = true;
    panel.style.cssText =
      "position:fixed;right:16px;bottom:54px;z-index:1051;width:300px;padding:12px;border-radius:10px;" +
      "border:1px solid rgba(128,128,128,.35);background:#fff;color:#1f2328;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.18);font:12px/1.5 system-ui,sans-serif;";
    panel.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:600">' +
      '<span>快捷建表与字段向导</span>' +
      '<button type="button" data-close style="' + btnCss + '">关闭</button></div>' +
      '<label style="display:block;margin-bottom:6px">表名<input data-name placeholder="例如 Notebook" style="width:100%;margin-top:2px;padding:4px 6px;border:1px solid #ccc;border-radius:4px"/></label>' +
      '<label style="display:block;margin-bottom:8px">字段（每行 名称:类型）<textarea data-fields rows="3" placeholder="title:String&#10;count:Integer" style="width:100%;margin-top:2px;padding:4px 6px;border:1px solid #ccc;border-radius:4px"></textarea></label>' +
      '<button type="button" data-submit style="' + btnCss + 'background:#0d6efd;color:#fff;border-color:#0d6efd">一键创建并打开</button>' +
      '<p data-msg role="status" style="margin:6px 0 0;color:#555"></p>';

    panel.querySelector("[data-close]").onclick = () => { panel.hidden = true; };
    panel.querySelector("[data-submit]").onclick = async () => {
      const msg = panel.querySelector("[data-msg]");
      const name = panel.querySelector("[data-name]").value.trim();
      const raw = panel.querySelector("[data-fields]").value.trim();
      const fields = raw
        ? raw.split(/\r?\n/).map((line) => {
            const [fname, ftype] = line.split(":").map((s) => s.trim());
            return fname ? { name: fname, type: ftype || "String" } : null;
          }).filter(Boolean)
        : [];
      try {
        msg.textContent = "正在创建表与字段...";
        const res = await createTableApi(name, fields);
        panel.hidden = true;
        await navigate(res.url);
      } catch (e) {
        msg.textContent = e.message;
      }
    };
    wizardBtn.onclick = () => { panel.hidden = !panel.hidden; };

    function detectCurrentTableName() {
      const m = location.pathname.match(/^\/list\/([^/]+)/);
      if (m) return decodeURIComponent(m[1]);
      if (/^\/table\/\d+/.test(location.pathname)) {
        const heading = document.querySelector("h1, h2, .breadcrumb-item.active, .card-header");
        const txt = (heading?.textContent || "").replace(/table/i, "").trim();
        if (txt) return txt.split(/\s+/)[0];
      }
      return "";
    }

    const activeTable = detectCurrentTableName();
    crudBtn.hidden = !activeTable;
    csvBtn.hidden = !activeTable;

    crudBtn.onclick = async () => {
      if (!activeTable) return;
      crudBtn.disabled = true;
      crudBtn.textContent = "生成中...";
      try {
        const res = await createCrudPageApi({ tableName: activeTable });
        await navigate(res.url);
      } catch (e) {
        report(e);
        crudBtn.disabled = false;
        crudBtn.textContent = "生成工作台";
      }
    };

    csvBtn.onclick = async () => {
      if (!activeTable) return;
      try {
        const res = await exportTableCsvApi(activeTable);
        const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${activeTable}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        csvBtn.textContent = "已导出";
        setTimeout(() => { csvBtn.textContent = "导出 CSV"; }, 1800);
      } catch (e) {
        report(e);
      }
    };

    bar.append(wizardBtn, crudBtn, csvBtn, newWinBtn);
    document.body.append(bar, panel);
  }

  async function navigate(url, options = {}, mode = "pushState") {
    const response = await fetch(url, {
      ...options,
      headers: { Accept: "text/html", "x-dopame-document": "upstream" },
      cache: "no-store",
    });
    if (!response.headers.get("content-type")?.includes("text/html"))
      throw Error("Expected a page, received HTTP " + response.status);
    const target = new URL(response.url || url, location.href);
    history[mode](null, "", target.pathname + target.search + (new URL(url, location.href)).hash);
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const scripts = [...page.querySelectorAll("script")].map((script) => {
      const marker = page.createComment("script");
      script.replaceWith(marker);
      return [script, marker];
    });
    for (const attr of page.documentElement.attributes)
      document.documentElement.setAttribute(attr.name, attr.value);
    document.documentElement.replaceChildren(page.head, page.body);
    for (const [script, marker] of scripts) {
      const node = document.createElement("script");
      for (const attr of script.attributes) node.setAttribute(attr.name, attr.value);
      node.textContent = script.textContent;
      if (node.src && loaded.has(node.src)) continue;
      const executable = !node.type || /^(module|(text|application)\/(java|ecma)script)$/i.test(node.type);
      const wait = executable && !node.noModule && (node.src || node.type === "module")
        ? new Promise((resolve, reject) => {
            node.onload = resolve;
            node.onerror = () => reject(Error("Failed to load " + (node.src || "module")));
          }) : null;
      if (node.src && executable) node.async = false;
      marker.replaceWith(node);
      if (wait) await wait;
      if (node.src) loaded.add(node.src);
    }
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    window.dispatchEvent(new Event("load"));
    installDopameToolkit();
    window.scrollTo(0, 0);
  }

  function sendForm(form, submitter) {
    const target = new URL(submitter?.getAttribute("formaction") || form.action, location.href);
    const method = (submitter?.getAttribute("formmethod") || form.method || "get").toUpperCase();
    const fields = new FormData(form);
    if (submitter?.name) fields.append(submitter.name, submitter.value);
    if (method === "GET") {
      target.search = new URLSearchParams(fields).toString();
      return navigate(target.href);
    }
    const body = form.enctype === "multipart/form-data" ? fields : new URLSearchParams(fields);
    return navigate(target.href, { method, body });
  }

  window.addEventListener("submit", (event) => {
    if (event.defaultPrevented || !event.target?.action) return;
    const form = event.target;
    if (new URL(form.action).origin !== location.origin || (form.target && form.target !== "_self")) return;
    event.preventDefault();
    sendForm(form, event.submitter).catch(report);
  });
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button > 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const anchor = event.target.closest?.("a[href]");
    if (!anchor || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
    const url = new URL(anchor.href, location.href);
    if (url.origin !== location.origin || (url.hash && url.pathname === location.pathname)) return;
    event.preventDefault();
    navigate(url.href).catch(report);
  });
  window.addEventListener("popstate", () => navigate(location.href, {}, "replaceState").catch(report));

  // Register Boss AI actions & window request handlers immediately to handle cold-start calls.
  (async () => {
    try {
      const { window: appWindow } = await acdeImport("acde:window");
      appWindow.on("request", (req) => {
        if (req?.kind === "open-path" && typeof req.path === "string" && req.path.startsWith("/")) {
          navigate(req.path).catch(report);
        }
      });
    } catch {}

    let actions;
    try {
      ({ actions } = await acdeImport("acde:actions"));
    } catch {
      return;
    }
    if (!actions?.handle) return;

    const wrap = (fn) => async (args, call) => {
      try {
        await waitReady(call);
        const output = await fn(args || {}, call);
        return { ok: true, output };
      } catch (error) {
        return { error: { code: "action_failed", message: error?.message || String(error) } };
      }
    };

    actions.handle("list_tables", wrap(async () => ({
      tables: await listTablesApi(),
    })));

    actions.handle("create_table", wrap(async (args) => {
      const res = await createTableApi(args.name, args.fields || []);
      await navigate(res.url);
      return res;
    }));

    actions.handle("add_field", wrap(async (args) => {
      const table = await resolveTable(args.tableId, args.tableName);
      const name = await addFieldApi(table.id, args);
      const url = `/table/${table.id}`;
      await navigate(url);
      return { tableId: table.id, name, type: String(args.type || "String"), url };
    }));

    actions.handle("create_crud_page", wrap(async (args) => {
      const res = await createCrudPageApi(args);
      await navigate(res.url);
      return res;
    }));

    actions.handle("submit_view_record", wrap(async (args) => {
      const viewName = String(args.viewName || "").trim();
      if (!viewName) throw Error("viewName is required");
      const viewPath = "/view/" + encodeURIComponent(viewName);
      const { csrf } = await scFetch(viewPath);
      if (!csrf) throw Error("Could not obtain CSRF token from " + viewPath);
      const payload = { _csrf: csrf };
      for (const [k, v] of Object.entries(args.fields || {})) payload[k] = String(v ?? "");
      const posted = await scFetch(viewPath, payload);
      const targetUrl = args.refreshPath ? String(args.refreshPath) : posted.url;
      await navigate(targetUrl);
      return { viewName, submitted: true, url: targetUrl };
    }));

    actions.handle("export_table_csv", wrap(async (args) => exportTableCsvApi(args.tableName)));
  })();

  bootPromise = (async () => {
    try {
      while (true) {
        const state = await (await fetch("/_dopame/ready", { cache: "no-store" })).json();
        const statusEl = document.querySelector('[role="status"]');
        if (statusEl) statusEl.textContent = state.status;
        if (state.failure) throw Error(state.status);
        if (state.ready) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      bootReady = true;
      await navigate(location.href, {}, "replaceState");
    } catch (error) {
      report(error);
    }
  })();
  await bootPromise;
}
