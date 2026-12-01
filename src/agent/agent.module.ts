import { BackendTools } from './tools/backend-tools.js';
import { Module } from '@nestjs/common';
import { DocumentsModule } from '../../test/fixtures/quality-documents.js';
import { TypegraphModule } from '../scripts/deploy-typegraph.js';
import { AgentController } from './agent.controller.js';
import { AgentService } from './agent.service.js';
import { ConversationContextService } from './conversation/conversation-context.service.js';
import { UserMemoryService } from './conversation/user-memory.service.js';
import { CustomToolsController } from './custom-tools.controller.js';
@Module({
  imports: [DocumentsModule, TypegraphModule],
  controllers: [AgentController, CustomToolsController],
  providers: [AgentService, BackendTools, ConversationContextService, UserMemoryService],
  exports: [BackendTools],
})
export class AgentModule {}
