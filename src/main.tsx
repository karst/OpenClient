import { createRoot } from "react-dom/client";
import "@fontsource-variable/figtree";
import "./styles.css";
import { api } from "./api";
import { App } from "./App";
import { Missing } from "./components/Missing";

const root = createRoot(document.getElementById("root")!);
api.missingHome().catch(() => null).then((gone) => root.render(gone ? <Missing path={gone} /> : <App />));
