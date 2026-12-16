import { tools } from "./tool-registry";
import axios from "axios";
import { filenameFromDisposition } from "../document-filename";
import type { buildToolDocumentRequest } from "./tool-document-form";

const client = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "/api/v1",
});
type Request = ReturnType<typeof buildToolDocumentRequest>["request"];

export async function renderDocument(request: Request) {
  const response = await client.post<Blob>("/public/tools/documents", request, {
    responseType: "blob",
    validateStatus: () => true,
  });
  if (
    response.status === 200 &&
    response.data.type.split(";")[0] === "application/pdf"
  ) {
    const documentTool = tools.find((tool) => tool.slug === request.tool);
    if (!documentTool || !("filePrefix" in documentTool))
      throw new Error("Unknown document tool");
    const prefix = documentTool.filePrefix;
    const fallback =
      prefix +
      "-" +
      (request.number || "1").replace(/[^A-Za-z0-9._-]/g, "_") +
      ".pdf";
    return {
      blob: response.data,
      filename:
        filenameFromDisposition(response.headers["content-disposition"]) ||
        fallback,
    };
  }
  const problem = await response.data
    .text()
    .then((text) => JSON.parse(text))
    .catch(() => null);
  if (response.status === 429) {
    const seconds = Number(problem?.retryAfterSeconds);
    return {
      message:
        Number.isFinite(seconds) && seconds > 0
          ? `Сервер зайнятий. Спробуйте через ${Math.ceil(seconds)} с.`
          : "Сервер зайнятий. Спробуйте за кілька секунд.",
    };
  }
  if (response.status === 400)
    return {
      message: "Перевірте введені дані.",
      field:
        typeof problem?.field === "string"
          ? (problem.field as string)
          : undefined,
    };
  return { message: "Не вдалося завантажити PDF. Спробуйте пізніше." };
}
