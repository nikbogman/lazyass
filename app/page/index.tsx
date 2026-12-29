import { createRoot } from "react-dom/client";

import { followLinks } from "./address.ts";
import { App } from "./app.tsx";
import { connect } from "./live.ts";
import { followLook } from "./look.ts";

followLook();
followLinks();
connect();
createRoot(document.getElementById("root")!).render(<App />);
