import { entregarApk } from "../_apk.js";
export const onRequest = (c) => entregarApk(c, "/app/version.json", "zona-gsm.apk");
