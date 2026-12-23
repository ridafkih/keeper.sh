import { render } from "preact";
import { SyncStatus } from "./sync-status";

const root = document.querySelector("#root");
if (root) {
  render(<SyncStatus />, root);
}
