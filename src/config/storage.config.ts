export default () => ({
  storage: {
    driver: process.env.STORAGE_DRIVER ?? 'disk', // 'disk' now, 's3' later
    diskRoot: process.env.STORAGE_DISK_ROOT ?? 'uploads',
    publicBaseUrl: process.env.STORAGE_PUBLIC_URL,
  },
});
