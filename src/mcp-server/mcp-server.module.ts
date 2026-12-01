import { Module, NestMiddleware, NestModule, MiddlewareConsumer, RequestMethod, Inject, Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AgentModule } from '../agent/agent.module.js';
import { DocumentsModule } from '../../test/fixtures/quality-documents.js';
import { TypegraphModule } from '../scripts/deploy-typegraph.js';
import { McpServerAdminController, McpServerController } from './mcp-server.controller.js';
import { McpServerService } from './mcp-server.service.js';

@Injectable()
class McpBearerMiddleware implements NestMiddleware {
  constructor(@Inject(McpServerService) private readonly service: McpServerService) {}
  use(req: Request, res: Response, next: NextFunction) {
    return this.service.bearerMiddleware()(req, res, next);
  }
}

@Module({
  imports: [AgentModule, DocumentsModule, TypegraphModule],
  controllers: [McpServerController, McpServerAdminController],
  providers: [McpServerService, McpBearerMiddleware],
})
export class McpServerModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(McpBearerMiddleware).forRoutes({ path: 'mcp', method: RequestMethod.ALL });
  }
}
