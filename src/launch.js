// Dopame can restart the per-window backend on a top-level reload. Fetch the
// initial document in the current window, then activate the upstream scripts.
export async function launch() {
  const status = document.querySelector('[role="status"]');
  try {
    while (true) {
      const state = await (await fetch("/_dopame/ready", {cache:"no-store"})).json();
      status.textContent = state.status;
      if (state.failure) return;
      if (state.ready) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const response = await fetch(location.pathname + location.search, {
      headers: {Accept: "text/html"}, cache: "no-store",
    });
    if (!response.ok) throw Error("HTTP " + response.status);
    const url = new URL(response.url);
    history.replaceState(null, "", url.pathname + url.search + location.hash);
    const source = new DOMParser().parseFromString(await response.text(), "text/html");
    const scripts = [...source.querySelectorAll("script")];
    const markers = scripts.map(script => {
      const marker = source.createComment("script");
      script.replaceWith(marker);
      return marker;
    });
    for (const attr of source.documentElement.attributes)
      document.documentElement.setAttribute(attr.name, attr.value);
    document.documentElement.replaceChildren(source.head, source.body);
    for (const [i, script] of scripts.entries()) {
      const node = document.createElement("script");
      for (const attr of script.attributes) node.setAttribute(attr.name, attr.value);
      node.textContent = script.textContent;
      const executable = !node.type || /^(module|(text|application)\/(java|ecma)script)$/i.test(node.type);
      const wait = executable && !node.noModule && (node.src || node.type === "module")
        ? new Promise((resolve, reject) => {
            node.onload = resolve;
            node.onerror = () => reject(Error("Failed to load " + (node.src || "module")));
          }) : null;
      if (node.src && executable) node.async = false;
      markers[i].replaceWith(node);
      if (wait) await wait;
    }
    document.dispatchEvent(new Event("DOMContentLoaded", {bubbles:true}));
    window.dispatchEvent(new Event("load"));
  } catch (error) {
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = "Could not open the workspace: " + error.message;
    document.body.append(message);
  }
}
