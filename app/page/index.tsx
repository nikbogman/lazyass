import { createRoot } from "react-dom/client";

import { followLinks } from "./address.ts";
import { App } from "./app.tsx";
import { connect } from "./live.ts";

const dark = matchMedia("(prefers-color-scheme: dark)");
const setTheme = () => void (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
setTheme();
dark.addEventListener("change", setTheme);

followLinks();
connect();
createRoot(document.getElementById("root")!).render(<App />);
