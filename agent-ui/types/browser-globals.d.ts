// Code that Playwright runs inside the page (page.evaluate) keeps its own state on window, e.g. window.__ftAdded.
interface Window { [key: string]: any }
