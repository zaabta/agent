import { Controller, Get, Module } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PrismaModule } from './prisma/prisma.module.js';
import { TypegraphModule } from './scripts/deploy-typegraph.js';
import { DocumentsModule } from '../test/fixtures/quality-documents.js';
import { AgentModule } from './agent/agent.module.js';
import { AuthModule } from './auth/auth.module.js';
import { LlmAdminModule } from './llm-admin/llm-admin.module.js';
import { McpServerModule } from './mcp-server/mcp-server.module.js';

@Controller()
@ApiTags('system')
class HealthController {
  @ApiOperation({ summary: 'Check API process availability and configured service adapters' })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      required: ['ok', 'service', 'database', 'retrieval'],
      properties: {
        ok: { type: 'boolean', example: true },
        service: { type: 'string', example: 'sitepilot-langgraph' },
        prototype: { type: 'boolean' },
        database: { type: 'string', example: 'prisma' },
        retrieval: { type: 'string', example: 'typegraph' },
      },
    },
  })
  @Get('health')
  health() {
    return {
      ok: true,
      service: 'sitepilot-langgraph',
      prototype: true,
      database: 'prisma',
      retrieval: 'typegraph',
    };
  }
}

@Module({
  imports: [PrismaModule, TypegraphModule, AuthModule, DocumentsModule, AgentModule, LlmAdminModule, McpServerModule],
  controllers: [HealthController],
})
export class AppModule {}
