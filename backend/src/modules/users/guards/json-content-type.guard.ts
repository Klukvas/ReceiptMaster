import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ApiErrors } from "../../../common/errors/ApiError";

const JSON_MEDIA_TYPE = /^application\/json\s*(;|$)/i;

/**
 * Accepts only `application/json` bodies, which stops a plain cross-site HTML form post. It is
 * not a CORS defence: production answers `/api/` preflights with `Access-Control-Allow-Origin: *`.
 */
@Injectable()
export class JsonContentTypeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const contentType = request.headers["content-type"];
    if (typeof contentType === "string" && JSON_MEDIA_TYPE.test(contentType)) {
      return true;
    }
    throw ApiErrors.UNSUPPORTED_MEDIA_TYPE("application/json");
  }
}
