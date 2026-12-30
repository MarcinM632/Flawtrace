// For the browser UI in public/js (tsconfig.public.json). The check there is for names, scope and arguments: a call to
// a function that no script defines, or one defined inside another function. Elements are left loose, because the
// pages read .value, .dataset and .checked from elements found by id everywhere.
interface Element { [key: string]: any }
interface EventTarget { [key: string]: any }
interface Window { [key: string]: any }
// Set on window by 00-tips.js and called by name from the other scripts.
declare var setTip: (el: any, html: string) => void;
declare var tipify: (root?: any) => void;
declare var ReportLang: { status: (s: any) => string; english: (t: any) => string; line: (t: any) => string };
