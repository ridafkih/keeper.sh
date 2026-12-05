import { render } from "preact";
import { FreeTimePicker } from "./free-time-picker";

const root = document.querySelector("#root");
if (root) {
  render(<FreeTimePicker />, root);
}
