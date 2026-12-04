import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class MessagesService {
  constructor(
    private prisma: PrismaService,
    private notificationsService: NotificationsService,
  ) {}

  private isAutomatedTestAccount(u: { email?: string | null; name?: string | null }): boolean {
    const email = (u.email || '').trim().toLowerCase();
    const name = (u.name || '').trim().toLowerCase();
    if (
      email.startsWith('test_') ||
      email.startsWith('test-') ||
      email.startsWith('e2e_') ||
      email.startsWith('probe_') ||
      email.startsWith('audit_') ||
      email.endsWith('@test.com') ||
      email.endsWith('@fitvant.test')
    ) {
      return true;
    }
    if (
      name === 'test schema' ||
      name === 'test reload' ||
      name === 'test user' ||
      name.startsWith('test ') ||
      name.startsWith('e2e ')
    ) {
      return true;
    }
    return false;
  }

  /**
   * Lists all real users in the system along with conversation metadata
   * (last message preview, unread count, active buddy badge).
   */
  async getContacts(userId: string) {
    const [otherUsers, activePair, recentMessages] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { not: userId } },
        select: {
          id: true,
          email: true,
          name: true,
          avatar: true,
          level: true,
          currentStreak: true,
          profile: {
            select: {
              fitnessLevel: true,
              primaryGoal: true,
            },
          },
        },
      }),
      this.prisma.buddyPair.findFirst({
        where: {
          OR: [{ user1Id: userId }, { user2Id: userId }],
          status: { in: ['ACTIVE', 'active'] },
        },
        select: {
          user1Id: true,
          user2Id: true,
        },
      }),
      this.prisma.directMessage.findMany({
        where: {
          OR: [{ senderId: userId }, { receiverId: userId }],
        },
        orderBy: { createdAt: 'desc' },
        take: 400,
      }),
    ]);

    const activeBuddyId = activePair
      ? activePair.user1Id === userId
        ? activePair.user2Id
        : activePair.user1Id
      : null;

    // Build last message & unread count per peer user
    const lastMessageByPeer = new Map<
      string,
      { content: string; createdAt: Date; senderId: string }
    >();
    const unreadByPeer = new Map<string, number>();

    for (const msg of recentMessages) {
      const peerId = msg.senderId === userId ? msg.receiverId : msg.senderId;
      if (!lastMessageByPeer.has(peerId)) {
        lastMessageByPeer.set(peerId, {
          content: msg.content,
          createdAt: msg.createdAt,
          senderId: msg.senderId,
        });
      }
      if (msg.receiverId === userId && !msg.isRead) {
        unreadByPeer.set(peerId, (unreadByPeer.get(peerId) || 0) + 1);
      }
    }

    const contacts = otherUsers
      .filter((u) => !this.isAutomatedTestAccount(u))
      .map((u) => {
        const lastMsg = lastMessageByPeer.get(u.id) || null;
        return {
          userId: u.id,
          name: u.name || u.email.split('@')[0],
          avatar:
            u.avatar ||
            `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(u.name || u.email)}`,
          level: u.level || 1,
          currentStreak: u.currentStreak || 0,
          fitnessLevel: u.profile?.fitnessLevel || 'BEGINNER',
          primaryGoal: u.profile?.primaryGoal || 'GENERAL_FITNESS',
          isBuddy: u.id === activeBuddyId,
          unreadCount: unreadByPeer.get(u.id) || 0,
          lastMessage: lastMsg
            ? {
                content: lastMsg.content,
                createdAt: lastMsg.createdAt.toISOString(),
                fromMe: lastMsg.senderId === userId,
              }
            : null,
        };
      })
      .sort((a, b) => {
        // 1. Conversations with recent messages first
        if (a.lastMessage && b.lastMessage) {
          return (
            new Date(b.lastMessage.createdAt).getTime() -
            new Date(a.lastMessage.createdAt).getTime()
          );
        }
        if (a.lastMessage) return -1;
        if (b.lastMessage) return 1;
        // 2. Active Buddy next
        if (a.isBuddy !== b.isBuddy) return a.isBuddy ? -1 : 1;
        // 3. Alphabetical
        return a.name.localeCompare(b.name);
      });

    const totalUnread = contacts.reduce((sum, c) => sum + c.unreadCount, 0);

    return {
      contacts,
      totalUnread,
    };
  }

  /**
   * Fetches paginated 1-1 message history between userId and partnerId (newest 20 by default),
   * supports loading older messages via `before` cursor and delta polling via `after` timestamp.
   */
  async getConversation(
    userId: string,
    partnerId: string,
    options?: { limit?: number; before?: string; after?: string },
  ) {
    if (userId === partnerId) {
      throw new BadRequestException('Không thể mở hội thoại với chính mình.');
    }

    const safeLimit = Math.min(Math.max(options?.limit ?? 20, 1), 50);
    const baseWhere = {
      OR: [
        { senderId: userId, receiverId: partnerId },
        { senderId: partnerId, receiverId: userId },
      ],
    };

    const partnerPromise = this.prisma.user.findUnique({
      where: { id: partnerId },
      select: {
        id: true,
        email: true,
        name: true,
        avatar: true,
        level: true,
        currentStreak: true,
        profile: {
          select: {
            fitnessLevel: true,
            primaryGoal: true,
          },
        },
      },
    });

    // Mode 1: Delta Polling (fetch only messages newer than `after`)
    if (options?.after) {
      const afterDate = new Date(options.after);
      if (Number.isNaN(afterDate.getTime())) {
        throw new BadRequestException('Tham số after không hợp lệ.');
      }

      const [partner, deltaMessages, latestReadByPartner] = await Promise.all([
        partnerPromise,
        this.prisma.directMessage.findMany({
          where: {
            ...baseWhere,
            createdAt: { gt: afterDate },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 50,
        }),
        this.prisma.directMessage.findFirst({
          where: {
            senderId: userId,
            receiverId: partnerId,
            isRead: true,
          },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
      ]);

      if (!partner) {
        throw new NotFoundException('Không tìm thấy người dùng.');
      }

      const hasUnread = deltaMessages.some((m) => m.senderId === partnerId && !m.isRead);
      if (hasUnread) {
        await this.prisma.directMessage.updateMany({
          where: {
            senderId: partnerId,
            receiverId: userId,
            isRead: false,
          },
          data: { isRead: true },
        });
        this.prisma.notification
          .updateMany({
            where: {
              userId,
              type: 'MESSAGE',
              link: `/messages?user=${partnerId}`,
              isRead: false,
            },
            data: { isRead: true },
          })
          .catch(() => {});
      }

      return {
        partner: {
          userId: partner.id,
          name: partner.name || partner.email.split('@')[0],
          avatar:
            partner.avatar ||
            `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(
              partner.name || partner.email,
            )}`,
          level: partner.level || 1,
          currentStreak: partner.currentStreak || 0,
          fitnessLevel: partner.profile?.fitnessLevel || 'BEGINNER',
          primaryGoal: partner.profile?.primaryGoal || 'GENERAL_FITNESS',
        },
        messages: deltaMessages.map((m) => ({
          id: m.id,
          senderId: m.senderId,
          receiverId: m.receiverId,
          content: m.content,
          isRead: m.senderId === partnerId ? true : m.isRead,
          createdAt: m.createdAt.toISOString(),
          fromMe: m.senderId === userId,
        })),
        hasMore: false,
        readUpTo: latestReadByPartner ? latestReadByPartner.createdAt.toISOString() : null,
      };
    }

    // Mode 2: Initial load (latest N) or Load Older (`before` cursor)
    let beforeDate: Date | null = null;
    if (options?.before) {
      const parsedDate = new Date(options.before);
      if (!Number.isNaN(parsedDate.getTime())) {
        beforeDate = parsedDate;
      } else {
        const cursorMsg = await this.prisma.directMessage.findUnique({
          where: { id: options.before },
          select: { createdAt: true },
        });
        if (cursorMsg) {
          beforeDate = cursorMsg.createdAt;
        }
      }
    }

    const [partner, descMessages] = await Promise.all([
      partnerPromise,
      this.prisma.directMessage.findMany({
        where: beforeDate
          ? {
              ...baseWhere,
              createdAt: { lt: beforeDate },
            }
          : baseWhere,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: safeLimit + 1,
      }),
    ]);

    if (!partner) {
      throw new NotFoundException('Không tìm thấy người dùng.');
    }

    const hasMore = descMessages.length > safeLimit;
    const sliced = hasMore ? descMessages.slice(0, safeLimit) : descMessages;
    const messages = sliced.reverse();

    // Mark unread messages sent by partner to current user as read (skip on older-page loads unless needed)
    if (!beforeDate) {
      const hasUnread = messages.some((m) => m.senderId === partnerId && !m.isRead);
      if (hasUnread) {
        await this.prisma.directMessage.updateMany({
          where: {
            senderId: partnerId,
            receiverId: userId,
            isRead: false,
          },
          data: { isRead: true },
        });
      }

      // Also clear any unread in-app MESSAGE notification from this partner
      this.prisma.notification
        .updateMany({
          where: {
            userId,
            type: 'MESSAGE',
            link: `/messages?user=${partnerId}`,
            isRead: false,
          },
          data: { isRead: true },
        })
        .catch(() => {});
    }

    return {
      partner: {
        userId: partner.id,
        name: partner.name || partner.email.split('@')[0],
        avatar:
          partner.avatar ||
          `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(
            partner.name || partner.email,
          )}`,
        level: partner.level || 1,
        currentStreak: partner.currentStreak || 0,
        fitnessLevel: partner.profile?.fitnessLevel || 'BEGINNER',
        primaryGoal: partner.profile?.primaryGoal || 'GENERAL_FITNESS',
      },
      messages: messages.map((m) => ({
        id: m.id,
        senderId: m.senderId,
        receiverId: m.receiverId,
        content: m.content,
        isRead: m.senderId === partnerId ? true : m.isRead,
        createdAt: m.createdAt.toISOString(),
        fromMe: m.senderId === userId,
      })),
      hasMore,
      readUpTo: null,
    };
  }

  /**
   * Sends a 1-1 direct message and dispatches an FCM Web Push notification to the recipient.
   */
  async sendMessage(userId: string, partnerId: string, rawContent: string) {
    if (userId === partnerId) {
      throw new BadRequestException('Không thể gửi tin nhắn cho chính mình.');
    }

    const content = (rawContent || '').trim();
    if (!content) {
      throw new BadRequestException('Nội dung tin nhắn không được để trống.');
    }
    if (content.length > 1000) {
      throw new BadRequestException('Tin nhắn tối đa 1000 ký tự.');
    }

    const [sender, receiver] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true },
      }),
      this.prisma.user.findUnique({
        where: { id: partnerId },
        select: { id: true, name: true, fcmToken: true, reminderEnabled: true },
      }),
    ]);

    if (!sender || !receiver) {
      throw new NotFoundException('Không tìm thấy người nhận tin nhắn.');
    }

    const created = await this.prisma.directMessage.create({
      data: {
        senderId: userId,
        receiverId: partnerId,
        content,
      },
    });

    const senderName = sender.name || sender.email.split('@')[0];
    const preview = content.length > 120 ? `${content.slice(0, 117)}...` : content;
    const targetLink = `/messages?user=${userId}`;

    // Create or update an unread In-App Notification so the Bell icon alerts the user cleanly
    // without flooding multiple duplicate rows from the same sender
    const existingUnread = await this.prisma.notification.findFirst({
      where: {
        userId: partnerId,
        type: 'MESSAGE',
        link: targetLink,
        isRead: false,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existingUnread) {
      await this.prisma.notification.update({
        where: { id: existingUnread.id },
        data: {
          title: `Tin nhắn mới từ ${senderName}`,
          message: preview,
          createdAt: new Date(),
        },
      });
      // Still dispatch FCM Web Push for the latest message
      if (receiver.fcmToken && receiver.reminderEnabled !== false) {
        this.notificationsService
          .sendFcmPushToToken(receiver.fcmToken, {
            title: `💬 ${senderName}`,
            body: preview,
            link: targetLink,
            type: 'MESSAGE',
          })
          .catch(() => {});
      }
    } else {
      // createNotification saves the In-App Notification AND dispatches FCM Push automatically
      await this.notificationsService.createNotification(partnerId, {
        type: 'MESSAGE',
        title: `Tin nhắn mới từ ${senderName}`,
        message: preview,
        link: targetLink,
      });
    }

    return {
      id: created.id,
      senderId: created.senderId,
      receiverId: created.receiverId,
      content: created.content,
      isRead: created.isRead,
      createdAt: created.createdAt.toISOString(),
      fromMe: true,
    };
  }
}
