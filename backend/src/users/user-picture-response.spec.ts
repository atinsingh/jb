import mongoose from 'mongoose';
import { UserSchema } from '../schemas/user.schema';
import { AuthController } from '../auth/auth.controller';

// JOB-162: the storage key of an uploaded photo never leaves the API, and every
// response that carries the account's picture signs a fresh link from it.
describe('profile picture in API responses', () => {
  const UserModel = mongoose.models.UserPictureResponse
    || mongoose.model('UserPictureResponse', UserSchema);

  const uploaded = () => new UserModel({
    email: 'coach@example.com',
    name: 'Coach',
    picture: 'https://bucket/avatars/u1/old.png?X-Amz-Expires=3600',
    pictureKey: 'avatars/u1/k.png',
  });

  it('strips pictureKey from serialized users', () => {
    const json: any = uploaded().toJSON();
    expect(json.pictureKey).toBeUndefined();
    expect(json.email).toBe('coach@example.com');
  });

  it('GET /api/auth/me returns a freshly signed picture and no storage key', async () => {
    const storage: any = { getSignedUrl: jest.fn(async (key: string) => `https://bucket/${key}?fresh`) };
    const controller = new AuthController({} as any, storage);

    const result: any = await controller.getCurrentUser({ user: uploaded() });

    expect(storage.getSignedUrl).toHaveBeenCalledWith('avatars/u1/k.png');
    expect(result.user.picture).toBe('https://bucket/avatars/u1/k.png?fresh');
    expect(result.user.pictureKey).toBeUndefined();
  });
});
