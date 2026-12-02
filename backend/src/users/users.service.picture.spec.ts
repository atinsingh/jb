import { NotFoundException } from '@nestjs/common';
import { UsersService } from './users.service';

// JOB-162: profile picture writes and removals must keep the object store
// in step with the user document, and never fail the request over cleanup.
describe('UsersService profile picture storage', () => {
  const logger: any = { setContext: jest.fn(), log: jest.fn(), warn: jest.fn() };

  const build = (existing: unknown, updated: unknown = { id: 'u1', email: 'a@b.com' }) => {
    const userModel: any = {
      findById: jest.fn(() => ({ select: jest.fn().mockResolvedValue(existing) })),
      findByIdAndUpdate: jest.fn(() => ({ select: jest.fn().mockResolvedValue(updated) })),
    };
    const storage: any = { delete: jest.fn().mockResolvedValue(undefined) };
    const service = new UsersService(userModel, logger, storage);
    return { service, userModel, storage };
  };

  it('sets picture and pictureKey, then deletes the previous different object', async () => {
    const { service, userModel, storage } = build({ pictureKey: 'avatars/u1/old.png' });

    await service.updateProfilePicture('u1', 'https://bucket/avatars/u1/new.png', 'avatars/u1/new.png');

    expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith(
      'u1',
      { $set: { picture: 'https://bucket/avatars/u1/new.png', pictureKey: 'avatars/u1/new.png' } },
      { new: true },
    );
    expect(storage.delete).toHaveBeenCalledWith('avatars/u1/old.png');
  });

  it('never deletes a previous object outside the user\'s own avatar folder', async () => {
    const { service, storage } = build({ pictureKey: 'resumes/other-user/cv.pdf' });

    await service.updateProfilePicture('u1', 'https://bucket/avatars/u1/new.png', 'avatars/u1/new.png');

    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('removes the picture and key, deletes the stored object, and skips delete for an external photo', async () => {
    const { service, userModel, storage } = build({ pictureKey: 'avatars/u1/a.png' });

    await service.removeProfilePicture('u1');

    expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith(
      'u1',
      { $unset: { picture: 1, pictureKey: 1 } },
      { new: true },
    );
    expect(storage.delete).toHaveBeenCalledWith('avatars/u1/a.png');

    storage.delete.mockClear();
    const external = build({});
    await external.service.removeProfilePicture('u1');
    expect(external.storage.delete).not.toHaveBeenCalled();
  });

  it('never deletes a key outside this user prefix on removal (defense in depth)', async () => {
    const { service, storage } = build({ pictureKey: 'avatars/someone-else/x.png' });

    await service.removeProfilePicture('u1');

    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('still removes the picture when the object delete rejects', async () => {
    const { service, storage } = build({ pictureKey: 'avatars/u1/a.png' });
    storage.delete.mockRejectedValue(new Error('bucket down'));

    await expect(service.removeProfilePicture('u1')).resolves.toBeDefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('throws NotFound for a missing user on removal', async () => {
    const { service, storage } = build(null);

    await expect(service.removeProfilePicture('missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.delete).not.toHaveBeenCalled();
  });
});
