import { entregarApk } from "../_apk.js";
export const onRequest = (c) => entregarApk(c, "/app/admin-version.json", "zg-admin.apk");
