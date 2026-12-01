self.addEventListener('push',event=>{
  let data;
  try {data=event.data?.json();} catch {return;}
  if (!data || typeof data.itemId !== 'string') return;
  event.waitUntil(self.registration.showNotification('Task Buddy reminder',{
    body:'An open task is due. Open Task Buddy for details.',
    tag:'task-buddy:' + data.itemId,
    data:{itemId:data.itemId}
  }));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const url = new URL('./',self.registration.scope);
  url.searchParams.set('task',event.notification.data.itemId);
  event.waitUntil(self.clients.openWindow(url.href));
});
