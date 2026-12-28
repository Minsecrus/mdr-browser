/** A saved web page. The browser shows it as a page, not mdr://reader. */
export const isWebArchive = (name: string) => /\.mht(ml)?$/i.test(name)
