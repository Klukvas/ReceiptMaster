import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  Optional,
  Post,
  Res,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Response } from "express";
import { ApiErrorResponse } from "../../../common/errors/ApiError";
import {
  notifyOps,
  OpsAlertsService,
} from "../../../common/ops-alerts/ops-alerts.service";
import {
  ApiFailureResponses,
  ApiJsonBody,
  ApiPdfResponse,
} from "../../../openapi/api-docs.decorators";
import { DocumentRenderService } from "../services/document-render.service";
import { PublicToolLimiter } from "./public-tool-limiter";
import {
  invalidDocument,
  PublicToolsExceptionFilter,
} from "./public-tools-exception.filter";
import { PublicToolsThrottlerGuard } from "./public-tools-throttler.guard";
import { toToolDocument } from "./tool-document";
import { PUBLIC_TOOLS, ToolDocument } from "./tool-catalog";
import { toolRequestSchemaAt } from "./tool-request.schema";

export function toolFilename(tool: ToolDocument, number: string) {
  const safeNumber = number.replace(/[^A-Za-z0-9._-]/g, "_");
  return `${PUBLIC_TOOLS[tool].filePrefix}-${safeNumber}.pdf`;
}

@ApiTags("public tools")
@Controller("public/tools")
@UseFilters(PublicToolsExceptionFilter)
@UseGuards(PublicToolsThrottlerGuard)
export class PublicToolsController {
  constructor(
    private readonly renders: DocumentRenderService,
    private readonly limiter: PublicToolLimiter,
    @Optional() private readonly alerts?: OpsAlertsService,
  ) {}

  @Post("documents")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  @ApiOperation({
    summary:
      "Download an invoice, act, primary waybill, sales receipt or quote without an account",
  })
  @ApiJsonBody("PublicToolDocumentRequest")
  @ApiPdfResponse(200, "PDF attachment, private and no-store")
  @ApiFailureResponses({
    400: "VALIDATION_ERROR with a dotted field path",
    429: "RATE_LIMITED with retryAfterSeconds",
  })
  async document(@Body() body: unknown, @Res() res: Response) {
    const now = new Date();
    const parsed = toolRequestSchemaAt(now).safeParse(body);
    if (!parsed.success)
      throw invalidDocument(parsed.error.issues[0].path.join(".") || "body");
    const request = parsed.data;
    const bytes = await this.limiter.run(async () => {
      const { config, order, context, number, branding } = toToolDocument(
        request,
        now,
      );
      try {
        const { html, snapshot } = await this.renders.prepare(
          "",
          config,
          order,
          number,
          undefined,
          context,
          undefined,
          now,
          branding,
        );
        // A paid job may have started during template preparation.
        this.limiter.assertRendererAvailable();
        return await this.renders.render(html, snapshot);
      } catch (error) {
        const status =
          error instanceof ApiErrorResponse
            ? error.statusCode
            : error instanceof HttpException
              ? error.getStatus()
              : 500;
        if (status >= 500) {
          notifyOps(this.alerts, { category: "public_pdf_failed" });
        }
        throw error;
      }
    });
    res
      .set({
        "Content-Type": "application/pdf",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
        "Content-Disposition": `attachment; filename="${toolFilename(request.tool, request.number)}"`,
      })
      .send(bytes);
  }
}
