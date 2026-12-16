import { ArgumentsHost, Catch, HttpException, Logger } from "@nestjs/common";
import { Response } from "express";
import { ApiError, ApiErrorResponse } from "../../../common/errors/ApiError";
import { GlobalExceptionFilter } from "../../../common/filters/GlobalExceptionFilter";
import { UnsafeInputError } from "../../../common/pipes/reject-unsafe-input.pipe";

export function invalidDocument(field: string) {
  return new ApiErrorResponse(
    "Invalid document request",
    "VALIDATION_ERROR",
    400,
    { field },
  );
}

@Catch()
export class PublicToolsExceptionFilter extends GlobalExceptionFilter {
  private readonly clientLogger = new Logger(PublicToolsExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    if (
      !(
        exception instanceof ApiErrorResponse ||
        exception instanceof HttpException
      )
    )
      return super.catch(exception, host);
    let status =
      exception instanceof ApiErrorResponse
        ? exception.statusCode
        : exception.getStatus();
    if (status < 400 || status >= 500) return super.catch(exception, host);

    const response = host.switchToHttp().getResponse<Response>();
    let body: ApiError;
    if (exception instanceof ApiErrorResponse) {
      body = exception.toJSON();
    } else {
      const detail = exception.getResponse() as
        | string
        | { message?: string; error?: string; errorCode?: string };
      body =
        typeof detail === "string"
          ? { error: detail, errorCode: "HTTP_EXCEPTION" }
          : {
              error: detail.message || detail.error || "Unknown error",
              errorCode: detail.errorCode || "HTTP_EXCEPTION",
            };
    }

    if (status === 429) {
      const seconds = Number(
        body.retryAfterSeconds ?? response.getHeader("Retry-After"),
      );
      const retryAfterSeconds =
        Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60;
      response.setHeader("Retry-After", retryAfterSeconds);
      body = {
        error:
          body.errorCode === "RATE_LIMITED"
            ? body.error
            : `Too many requests. Try again in ${retryAfterSeconds} seconds.`,
        errorCode: "RATE_LIMITED",
        retryAfterSeconds,
      };
    } else if (body.errorCode === "DOCUMENT_REQUISITES_MISSING") {
      const fields = body.fields;
      status = 400;
      body = invalidDocument(
        Array.isArray(fields) && typeof fields[0] === "string"
          ? fields[0]
          : "body",
      ).toJSON();
    } else if (exception instanceof UnsafeInputError) {
      const path = exception.field.replace(/\[(\d+)\]/g, ".$1");
      body = invalidDocument(
        /^[a-zA-Z0-9.]+$/.test(path) ? path : "body",
      ).toJSON();
    } else if (status === 400 && body.errorCode !== "VALIDATION_ERROR") {
      body = invalidDocument("body").toJSON();
    }
    this.clientLogger.warn(`Public tools HTTP ${status} ${body.errorCode}`);
    response.status(status).json(body);
  }
}
