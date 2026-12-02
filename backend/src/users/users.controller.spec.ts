import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { StorageService } from '../storage';
import { BillingService } from '../billing/billing.service';

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('UsersController.updateProfilePicture (storage migration)', () => {
  let controller: UsersController;

  const usersService = {
    updateProfilePicture: jest.fn(),
    removeProfilePicture: jest.fn(),
    getProfile: jest.fn(),
  };
  const storage = {
    put: jest.fn(),
    getSignedUrl: jest.fn(),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const billing = {
    getUserInvoices: jest.fn(),
  };

  const req = { user: { _id: 'u1', email: 'a@b.com' } };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: usersService },
        { provide: StorageService, useValue: storage },
        { provide: BillingService, useValue: billing },
      ],
    }).compile();

    controller = moduleRef.get<UsersController>(UsersController);
  });

  it('puts the avatar under a unique avatars/<userId>/ key and persists the served url and key', async () => {
    const file: any = {
      originalname: 'me.PNG',
      buffer: PNG_BYTES,
      mimetype: 'image/png',
    };
    storage.put.mockResolvedValue({ key: 'ignored', url: '/uploads/avatars/u1.png' });
    usersService.updateProfilePicture.mockResolvedValue({ id: 'u1', picture: '/uploads/avatars/u1.png' });

    const result = await controller.updateProfilePicture(file, req);

    const key = storage.put.mock.calls[0][0];
    expect(key).toMatch(/^avatars\/u1\/[0-9a-f-]{36}\.png$/);
    expect(storage.put).toHaveBeenCalledWith(key, file.buffer, {
      contentType: 'image/png',
    });
    // JOB-162: the storage key is kept so a fresh link can be signed later;
    // the S3 driver's put() URL is presigned and expires.
    expect(usersService.updateProfilePicture).toHaveBeenCalledWith(
      'u1',
      '/uploads/avatars/u1.png',
      key,
    );
    expect(result.pictureUrl).toBe('/uploads/avatars/u1.png');
    expect(result.message).toBe('Profile picture updated successfully');
  });

  it('deletes the uploaded object when the profile update fails (JOB-162)', async () => {
    const file: any = { originalname: 'me.png', buffer: PNG_BYTES, mimetype: 'image/png' };
    storage.put.mockResolvedValue({ key: 'ignored', url: '/uploads/avatars/u1.png' });
    usersService.updateProfilePicture.mockRejectedValue(new Error('database unavailable'));

    await expect(controller.updateProfilePicture(file, req)).rejects.toThrow('database unavailable');

    const key = storage.put.mock.calls[0][0];
    expect(storage.delete).toHaveBeenCalledWith(key);
  });

  it('rejects HTML bytes named .png before anything is stored (JOB-162 content check)', async () => {
    const file: any = {
      originalname: 'a.png',
      buffer: Buffer.from('<html><script>alert(1)</script></html>'),
      mimetype: 'image/png',
    };

    await expect(controller.updateProfilePicture(file, req)).rejects.toThrow(
      new BadRequestException('Invalid image. Use a JPG, PNG, GIF, or WEBP file.'),
    );
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('stores real PNG bytes as image/png with a .png key even when the name and mimetype say otherwise', async () => {
    const file: any = {
      originalname: 'x.jpg',
      buffer: PNG_BYTES,
      mimetype: 'text/html',
    };
    storage.put.mockResolvedValue({ key: 'ignored', url: '/uploads/avatars/u1.png' });
    usersService.updateProfilePicture.mockResolvedValue({ id: 'u1' });

    await controller.updateProfilePicture(file, req);

    expect(storage.put).toHaveBeenCalledWith(
      expect.stringMatching(/^avatars\/u1\/[0-9a-f-]{36}\.png$/),
      file.buffer,
      { contentType: 'image/png' },
    );
  });

  it('returns a freshly signed picture link from the stored key, not the expired upload link (JOB-162)', async () => {
    const stored = { _id: 'u1', picture: 'https://bucket/avatars/u1.png?X-Amz-Expires=3600&old', pictureKey: 'avatars/u1.png' };
    usersService.getProfile.mockResolvedValue({ ...stored, toJSON: () => ({ id: 'u1', picture: stored.picture }) });
    storage.getSignedUrl.mockResolvedValue('https://bucket/avatars/u1.png?fresh');

    const result = await controller.getProfile(req);

    expect(storage.getSignedUrl).toHaveBeenCalledWith('avatars/u1.png');
    expect(result.user.id).toBe('u1');
    expect(result.user.picture).toBe('https://bucket/avatars/u1.png?fresh');
  });

  it('returns the profile with no picture when signing fails, instead of failing the page (JOB-162)', async () => {
    const stored = { _id: 'u1', picture: 'https://bucket/avatars/u1.png?old', pictureKey: 'avatars/u1.png' };
    usersService.getProfile.mockResolvedValue({ ...stored, toJSON: () => ({ id: 'u1', picture: stored.picture }) });
    storage.getSignedUrl.mockRejectedValue(new Error('bucket unavailable'));

    const result = await controller.getProfile(req);

    expect(result.user.id).toBe('u1');
    expect(result.user.picture).toBeUndefined();
  });

  it('leaves an external sign-in picture alone when there is no stored key (JOB-162)', async () => {
    const stored = { _id: 'u1', picture: 'https://lh3.googleusercontent.com/a/photo' };
    usersService.getProfile.mockResolvedValue({ ...stored, toJSON: () => ({ id: 'u1', picture: stored.picture }) });

    const result = await controller.getProfile(req);

    expect(storage.getSignedUrl).not.toHaveBeenCalled();
    expect(result.user.id).toBe('u1');
    expect(result.user.picture).toBe('https://lh3.googleusercontent.com/a/photo');
  });

  it('removes the profile picture (JOB-162)', async () => {
    usersService.removeProfilePicture.mockResolvedValue({ id: 'u1' });

    const result = await controller.removeProfilePicture(req);

    expect(usersService.removeProfilePicture).toHaveBeenCalledWith('u1');
    expect(result.message).toBe('Profile picture removed');
  });

  it('throws BadRequest when no file is uploaded', async () => {
    await expect(
      controller.updateProfilePicture(undefined as any, req),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.put).not.toHaveBeenCalled();
  });
});
