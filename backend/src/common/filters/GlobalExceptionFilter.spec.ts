import {
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import * as Sentry from "@sentry/nestjs";
import { initSentry } from "../sentry";
import { QueryFailedError } from "typeorm";
import { GlobalExceptionFilter } from "./GlobalExceptionFilter";
import { ApiErrorResponse, ApiErrors } from "../errors/ApiError";

jest.mock("@sentry/nestjs", () => ({
  init: jest.fn(() => ({})),
  captureException: jest.fn(),
}));

describe("GlobalExceptionFilter", () => {
  let filter: GlobalExceptionFilter;
  let mockResponse: any;
  let mockHost: any;

  beforeEach(() => {
    jest.clearAllMocks();
    initSentry("https://abc@o123.ingest.de.sentry.io/1");
    filter = new GlobalExceptionFilter();

    mockResponse = {
      getHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
      }),
    };
  });

  it.each([new Error("unexpected"), "unknown", null])(
    "reports %p once before sending the response",
    (exception) => {
      filter.catch(exception, mockHost);
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(Sentry.captureException).toHaveBeenCalledWith(exception);
      expect(
        jest.mocked(Sentry.captureException).mock.invocationCallOrder[0],
      ).toBeLessThan(mockResponse.json.mock.invocationCallOrder[0]);
    },
  );

  it.each([
    new ApiErrorResponse("Custom error", "CUSTOM_CODE", 422),
    new HttpException("Not found", 404),
    new HttpException("Deliberate server error", 500),
    new ThrottlerException(),
    Object.assign(new Error("Body too large"), {
      status: 413,
      type: "entity.too.large",
      expose: true,
    }),
    ApiErrors.RECEIPT_GENERATION_FAILED("order-1"),
  ])("skips intentional and client errors (%p)", (exception) => {
    filter.catch(exception, mockHost);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("preserves the generic 500 response when capture fails", () => {
    jest.mocked(Sentry.captureException).mockImplementationOnce(() => {
      throw new Error("capture failed");
    });
    filter.catch(new Error("unexpected"), mockHost);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(mockResponse.status).toHaveBeenCalledWith(500);
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Internal server error",
      errorCode: "INTERNAL_SERVER_ERROR",
    });
  });

  it("should handle ApiErrorResponse", () => {
    const exception = new ApiErrorResponse("Custom error", "CUSTOM_CODE", 422);

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(422);
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Custom error",
      errorCode: "CUSTOM_CODE",
    });
  });

  it("should handle HttpException with string response", () => {
    const exception = new HttpException("Not found", HttpStatus.NOT_FOUND);

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Not found",
      errorCode: "HTTP_EXCEPTION",
    });
  });

  it("should handle HttpException with object response", () => {
    const exception = new HttpException(
      { message: "Bad request", errorCode: "VALIDATION_FAILED" },
      HttpStatus.BAD_REQUEST,
    );

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Bad request",
      errorCode: "VALIDATION_FAILED",
    });
  });

  it("should handle HttpException with object response using error field", () => {
    const exception = new HttpException(
      { error: "Some error" },
      HttpStatus.BAD_REQUEST,
    );

    filter.catch(exception, mockHost);

    expect(mockResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: "Some error" }),
    );
  });

  it("should handle HttpException with empty object response", () => {
    const exception = new HttpException({}, HttpStatus.BAD_REQUEST);

    filter.catch(exception, mockHost);

    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Unknown error",
      errorCode: "HTTP_EXCEPTION",
    });
  });

  it("should answer a regular Error with a generic message", () => {
    const exception = new Error("Something broke");

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Internal server error",
      errorCode: "INTERNAL_SERVER_ERROR",
    });
  });

  it("keeps database error text out of the response but in the log", () => {
    const logError = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const exception = new QueryFailedError(
      'INSERT INTO "products"("name") VALUES ($1)',
      ["Widget"],
      new Error(
        'null value in column "name" of relation "products" violates not-null constraint',
      ),
    );

    try {
      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
      expect(mockResponse.json).toHaveBeenCalledWith({
        error: "Internal server error",
        errorCode: "INTERNAL_SERVER_ERROR",
      });
      expect(logError).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          detail: expect.stringContaining('relation "products"'),
          stack: expect.any(String),
        }),
      );
    } finally {
      // No restoreMocks in the jest config: a failed assertion must not leave
      // the logger silenced for the rest of the file.
      logError.mockRestore();
    }
  });

  it("passes the message of a deliberate 500 ApiErrorResponse through", () => {
    filter.catch(ApiErrors.RECEIPT_GENERATION_FAILED("order-1"), mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Failed to generate receipt for order order-1",
      errorCode: "RECEIPT_GENERATION_FAILED",
    });
  });

  it("should handle unknown exception types", () => {
    filter.catch("string error", mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: "Unknown error occurred",
      errorCode: "UNKNOWN_ERROR",
    });
  });

  it("should handle null exception", () => {
    filter.catch(null, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  });
});

describe("GlobalExceptionFilter: error details", () => {
  it("keeps the machine-readable fields of DOCUMENT_REQUISITES_MISSING", () => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      switchToHttp: () => ({ getResponse: () => ({ status }) }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      ApiErrors.DOCUMENT_REQUISITES_MISSING(
        "invoice",
        ["seller.iban"],
        ["buyer.taxId"],
      ),
      host,
    );

    expect(status).toHaveBeenCalledWith(422);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "DOCUMENT_REQUISITES_MISSING",
        fields: ["seller.iban"],
        warnings: ["buyer.taxId"],
      }),
    );
  });
});
