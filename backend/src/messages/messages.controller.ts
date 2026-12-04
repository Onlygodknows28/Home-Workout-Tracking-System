import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsString } from 'class-validator';
import { MessagesService } from './messages.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

class SendMessageDto {
  @IsString()
  content: string;
}

@ApiTags('Direct Messages (User-to-User Chat)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('messages')
export class MessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Get('contacts')
  @ApiOperation({ summary: 'List all real users with latest message preview and unread counts' })
  async getContacts(@CurrentUser('id') userId: string) {
    return this.messagesService.getContacts(userId);
  }

  @Get('conversation/:partnerId')
  @ApiOperation({
    summary: 'Get paginated 1-1 message history or delta updates after a timestamp',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'before', required: false, type: String })
  @ApiQuery({ name: 'after', required: false, type: String })
  async getConversation(
    @CurrentUser('id') userId: string,
    @Param('partnerId') partnerId: string,
    @Query('limit') limit?: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
  ) {
    const parsedLimit = limit ? parseInt(limit, 10) : undefined;
    return this.messagesService.getConversation(userId, partnerId, {
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
      before,
      after,
    });
  }

  @Post('send/:partnerId')
  @ApiOperation({ summary: 'Send a direct message to another user and trigger FCM Push Notification' })
  async sendMessage(
    @CurrentUser('id') userId: string,
    @Param('partnerId') partnerId: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.messagesService.sendMessage(userId, partnerId, dto.content);
  }
}
