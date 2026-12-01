import {createClient} from 'npm:@supabase/supabase-js@2.86.0';
import webpush from 'npm:web-push@3.6.7';

const env = (key: string) => Deno.env.get(key);
const db = createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth:{autoRefreshToken:false,persistSession:false}
});
type Candidate = {
  user_id: string;
  item_id: string;
  due_at: string;
  endpoint: string;
  subscription: {endpoint: string; keys: {auth: string; p256dh: string}};
};

function allowedEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    const host = url.hostname;
    const permitted = host === 'fcm.googleapis.com' || host.endsWith('.push.services.mozilla.com') ||
      host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com');
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      !url.hash && permitted && endpoint.length <= 2048;
  } catch {
    return false;
  }
}

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response('Method not allowed',{status:405});
  const secret = env('TASK_BUDDY_CRON_SECRET');
  if (!secret || request.headers.get('Authorization') !== 'Bearer ' + secret) {
    return new Response('Unauthorized',{status:401});
  }
  const subject = env('TASK_BUDDY_PUSH_SUBJECT');
  const publicKey = env('TASK_BUDDY_VAPID_PUBLIC');
  const privateKey = env('TASK_BUDDY_VAPID_PRIVATE');
  if (!subject || !publicKey || !privateKey) return new Response('Push settings missing',{status:503});

  const {data,error} = await db.rpc('claim_task_buddy_push');
  if (error) {
    console.error('Push claim failed',error.code);
    return new Response('Unable to load due reminders',{status:500});
  }
  let sent = 0, failed = 0;
  for (const job of (data || []) as Candidate[]) {
    const {user_id,item_id,due_at,endpoint,subscription} = job;
    const receipt = db.from('task_buddy_push_deliveries').update({done:true})
      .eq('user_id',user_id).eq('item_id',item_id).eq('due_at',due_at).eq('endpoint',endpoint);
    if (!allowedEndpoint(endpoint) || subscription.endpoint !== endpoint) {
      await receipt;
      continue;
    }
    try {
      await webpush.sendNotification(subscription,JSON.stringify({itemId:item_id}), {
        vapidDetails:{subject,publicKey,privateKey}, TTL:3600, timeout:5000
      });
      const result = await receipt;
      if (result.error) console.error('Push receipt write failed',result.error.code);
      sent++;
    } catch (error) {
      const status = Number((error as {statusCode?:number}).statusCode);
      // Invalid subscriptions cannot recover. Transient failures become eligible again after the claim lease.
      if ([400,404,410].includes(status)) await receipt;
      failed++;
    }
  }
  return Response.json({sent,failed});
});
