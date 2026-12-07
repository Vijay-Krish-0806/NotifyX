/**
 * Keeps /health/ready answering in Terminus's format when a critical dependency is down.
 *
 * Terminus reports "not ready" by THROWING a ServiceUnavailableException whose body is the full
 * health result ({ status: 'error', info, error, details }). Without this filter the global
 * ProblemDetailsFilter would catch it and replace that body with a problem+json one, and load
 * balancers, dashboards and our readiness tests, which read the Terminus shape, would lose
 * which dependency failed.
 *
 * Applied with @UseFilters on the readiness method only. Nest tries the method's filters before
 * the global one, so this wins for that route and nowhere else. It catches only
 * ServiceUnavailableException; any other error on the route still becomes problem+json.
 */
import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
// The lint rule against Nest's HttpException subclasses is about THROWING them (they have no
// stable code). Here we only catch the one Terminus throws. A separate one-name import, so the
// exemption covers exactly this name, and a formatter cannot move it out of the comment's reach.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';

@Catch(ServiceUnavailableException)
export class HealthCheckFailureFilter implements ExceptionFilter {
  catch(exception: ServiceUnavailableException, host: ArgumentsHost): void {
    // getResponse() is the object Terminus passed to the exception: the health result itself.
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(exception.getStatus())
      .json(exception.getResponse());
  }
}
