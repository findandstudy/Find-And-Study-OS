/** CSV stays on the small native path. Only Excel workbooks load SheetJS. */
export async function bulkFileToCsv(file: File, emptySheetError: string): Promise<string> {
  if (!/\.(xlsx|xls)$/i.test(file.name)) return file.text();
  const [XLSX, buffer] = await Promise.all([import("xlsx"), file.arrayBuffer()]);
  const workbook = XLSX.read(buffer, { type: "array" });
  const first = workbook.SheetNames[0];
  if (!first) throw new Error(emptySheetError);
  return XLSX.utils.sheet_to_csv(workbook.Sheets[first]);
}

export async function downloadSampleWorkbook(csv: string, filename: string): Promise<void> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(csv, { type: "string" });
  const data = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
  const url = URL.createObjectURL(new Blob([data], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}
