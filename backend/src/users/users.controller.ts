import {
  Controller,
  Get,
  Delete,
  Patch,
  Post,
  UseGuards,
  Request,
  Body,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { memoryStorage } from 'multer';
import { randomUUID } from 'crypto';
import { extname } from 'path';
import { StorageService } from '../storage';
import { BillingService } from '../billing/billing.service';
import { publicPicture } from './users.service';

// The client's name and mimetype are not trusted: the stored type comes from the bytes.
const sniffImage = (buf: Buffer): { ext: string; contentType: string } | undefined => {
  const head = (n: number) => buf.subarray(0, n);
  if (head(3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { ext: '.jpg', contentType: 'image/jpeg' };
  if (head(8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { ext: '.png', contentType: 'image/png' };
  if (head(6).equals(Buffer.from('GIF87a')) || head(6).equals(Buffer.from('GIF89a'))) return { ext: '.gif', contentType: 'image/gif' };
  if (head(4).equals(Buffer.from('RIFF')) && buf.subarray(8, 12).equals(Buffer.from('WEBP'))) return { ext: '.webp', contentType: 'image/webp' };
  return undefined;
};

const fileFilter = (req: any, file: Express.Multer.File, cb: any) => {
  const allowedTypes = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  const ext = extname(file.originalname).toLowerCase();

  if (allowedTypes.includes(ext)) {
    cb(null, true);
  } else {
    cb(
      new BadRequestException(
        'Invalid file type. Only JPG, PNG, GIF, and WEBP allowed.',
      ),
      false,
    );
  }
};

@ApiTags('users')
@Controller('users')
export class UsersController {
  private readonly logger = new Logger(UsersController.name);

  constructor(
    private usersService: UsersService,
    private readonly storageService: StorageService,
    private readonly billingService: BillingService,
  ) {}

  @Get('profile')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Get current user profile',
    description: 'Returns the authenticated user\'s profile. Uses JWT token to identify the user - no userId parameter needed.',
  })
  @ApiResponse({ status: 200, description: 'Profile retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async getProfile(@Request() req) {
    const user: any = await this.usersService.getProfile(req.user._id.toString());
    // toJSON (not toObject) keeps the schema transform that exposes `id` and hides pictureKey.
    const plain = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
    delete plain.pictureKey;
    plain.picture = await publicPicture(this.storageService, user);
    return { message: 'Profile retrieved successfully', user: plain };
  }

  @Get('invoices')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: "Get the current user's billing history",
    description:
      'Read straight from Stripe by the stored customer id. A user who never ' +
      'checked out has no Stripe customer and gets an empty list, not an error.',
  })
  @ApiResponse({ status: 200, description: 'Invoices retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getInvoices(@Request() req) {
    const invoices = await this.billingService.getUserInvoices(
      req.user._id.toString(),
    );
    return { invoices };
  }

  @Get('autofill-payload')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Autofill payload for the browser extension',
    description:
      'Returns the candidate profile fields the extension fills into external ATS forms. Only includes information the user has already provided; the extension fills, then pauses for the user to review and submit.',
  })
  @ApiResponse({ status: 200, description: 'Autofill payload retrieved' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getAutofillPayload(@Request() req) {
    const payload = await this.usersService.getAutofillPayload(
      req.user._id.toString(),
    );
    return { payload };
  }

  @Patch('profile')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update user profile' })
  @ApiBody({ type: UpdateProfileDto })
  @ApiResponse({ status: 200, description: 'Profile updated successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async updateProfile(
    @Request() req,
    @Body() updateProfileDto: UpdateProfileDto,
  ) {
    this.logger.log(
      `Updating profile for user: ${req.user?.email || 'unknown'}`,
    );
    const user = await this.usersService.updateProfile(
      req.user._id.toString(),
      updateProfileDto,
    );
    return {
      message: 'Profile updated successfully',
      user,
    };
  }

  @Post('profile/picture')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('picture', {
      storage: memoryStorage(),
      limits: {
        fileSize: 5 * 1024 * 1024, // 5MB
      },
      fileFilter,
    }),
  )
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Upload profile picture' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        picture: {
          type: 'string',
          format: 'binary',
          description: 'Profile picture (JPG, PNG, GIF, WEBP, max 5MB)',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Profile picture updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid file type or no file uploaded' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async updateProfilePicture(
    @UploadedFile() file: Express.Multer.File,
    @Request() req,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }

    this.logger.log(
      `Uploading profile picture for user: ${req.user?.email || 'unknown'}`,
    );

    const image = sniffImage(file.buffer);
    if (!image) {
      throw new BadRequestException('Invalid image. Use a JPG, PNG, GIF, or WEBP file.');
    }

    // Persist the uploaded avatar via the storage abstraction (local disk or
    // S3 depending on config) and store the served URL on the user. A fresh key
    // per upload keeps browsers and CDNs from serving the previous picture.
    const key = `avatars/${req.user._id}/${randomUUID()}${image.ext}`;
    const { url: pictureUrl } = await this.storageService.put(key, file.buffer, {
      contentType: image.contentType,
    });

    let user;
    try {
      user = await this.usersService.updateProfilePicture(
        req.user._id.toString(),
        pictureUrl,
        key,
      );
    } catch (error) {
      // The upload is unreferenced if the profile could not be updated.
      await this.storageService.delete(key).catch(() => undefined);
      throw error;
    }

    return {
      message: 'Profile picture updated successfully',
      user,
      pictureUrl,
    };
  }

  @Delete('profile/picture')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Remove profile picture' })
  @ApiResponse({ status: 200, description: 'Profile picture removed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async removeProfilePicture(@Request() req) {
    const user = await this.usersService.removeProfilePicture(req.user._id.toString());
    return { message: 'Profile picture removed', user };
  }

  /*
   * Email change, password change, and the two password-reset routes used to
   * live here. Supabase Auth owns credentials now: the frontend calls
   * supabase.auth.updateUser() and resetPasswordForEmail() directly, so these
   * would have been a second, diverging way to change the same secret.
   *
   * The email route was already broken by the migration: it verified the
   * supplied password against the Mongo hash, which Supabase no longer keeps
   * up to date.
   */
}

