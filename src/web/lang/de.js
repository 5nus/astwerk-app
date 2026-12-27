// The German texts of the interface, one catalog per part of the app.
import board from "./de/board.js";
import contents from "./de/contents.js";
import control from "./de/control.js";
import core from "./de/core.js";
import entry from "./de/entry.js";
import files from "./de/files.js";
import rooms from "./de/rooms.js";
import settings from "./de/settings.js";
import shell from "./de/shell.js";
import site from "./de/site.js";

export default Object.assign({}, core, shell, board, rooms, entry, files, control, contents, settings, site);
