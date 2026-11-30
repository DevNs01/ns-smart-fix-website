import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { buildQuotationPdf } from '../api/quotation-pdf.js';

// Local-only review harness. Every record and mutation exists in memory.
const [port = '4173', root = process.cwd()] = process.argv.slice(2);
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12,'0')}`;
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0,10);
const stamp = offset => new Date(Date.now() + offset * 86400000).toISOString();
const role = process.env.NS_MOBILE_PREVIEW_ROLE === 'staff' ? 'staff' : 'admin';
const customers = [
  ['Cedar Bridge Facilities','Maya Chen'],
  ['Meridian Learning Studio','Zara Lim'],
  ['Harbourview Design Collective and Engineering Services','Noah Tan'],
  ['Summit Avenue Holdings','Amir Low'],
  ['Atlas Community Centre','Kavita Noor'],
  ['Wren & Birch Workspace','Elena Goh']
].map(([name, contact_person],i)=>({
  id:id(i+1),name,contact_person,customer_type:'company',customer_code:`DEMO-${i+1}`,
  phone:`03-5550 01${i}0`,email:`preview-${i+1}@example.invalid`,is_active:true
}));
const details = new Map();
const quotations = [
  [0,'Replace meeting-room access points','sent',2375,2],
  [1,'Lighting upgrades in the reception area','draft',680,12],
  [2,'Network and workstation upgrades for the new project office','accepted',7420,5],
  [3,'Cable tracing and label installation','sent',920,6],
  [4,'Power inspection and equipment commissioning','expired',1850,-2],
  [5,'Training room video conferencing setup','accepted',3150,9],
  [2,'Equipment mounting and commissioning','rejected',1150,-3],
  [1,'Spare cabling and installation on level two','converted_to_invoice',580,8],
  [4,'Site inspection and remedial works','cancelled',340,-7]
].map(([customerIndex, project_title,status,grand_total,expires],i)=>{
  const customer = customers[customerIndex];
  const quote = {
    id:id(i+101),quotation_number:i===2?'NSS-QT-202611-1048-REGIONAL-OFFICE':'NSS-QT-202611-0'+(91-i),
    quotation_date:day(-i),expiry_date:day(expires),created_at:stamp(-i-1),
    customer_id:customer.id,customer_snapshot:{...customer},project_title,status,grand_total,
    sent_at:status==='draft'?null:stamp(-i-0.5),sent_to:status==='draft'?null:customer.email,
    subtotal:grand_total,discount_amount:0,tax_percent:0,other_charges:0
  };
  details.set(quote.id,[
    { id:randomUUID(),description:'Equipment and materials',quantity:1,unit_price:grand_total-240,line_total:grand_total-240 },
    { id:randomUUID(),description:'Installation and testing',quantity:1,unit_price:240,line_total:240 }
  ]);
  return quote;
});
const settings = { company_name:'NS Smart Fix Solution',default_invoice_payment_days:30 };
const activeQuotes = () => quotations.filter(q=>!q.archived_at);
const json = (response, status, data) => {
  response.statusCode = status;
  response.setHeader('Content-Type','application/json; charset=utf-8');
  response.setHeader('Cache-Control','no-store');
  response.end(JSON.stringify(data));
};
async function readBody(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return body ? JSON.parse(body) : {};
}

async function api(request,response,url) {
  const action = url.searchParams.get('action');
  const body = request.method==='POST' ? await readBody(request) : {};
  const quote = quotations.find(item=>item.id===(body.id || url.searchParams.get('id')));
  switch (action) {
  case 'session': return json(response,200,{profile:{ id:id(500),full_name:'Taylor Lim',role },mfaRequired:false,idleRemainingMs:300000});
  case 'activity': return json(response,200,{idleRemainingMs:300000});
  case 'logout': return json(response,200,{ok:true});
  case 'dashboard': return json(response,200,{
    summary:{outstandingBalance:6510,invoices:7,overdueBalance:620,overdueInvoices:1,paidThisMonth:12980,
      paymentsThisMonth:4,newRequests:0,cashBalance:18690,receivables:6510,payables:2380,profit:5240},
    workQueue:{requests:[],quotations:activeQuotes().filter(q=>q.status==='sent').slice(0,2),invoices:[]}
  });
  case 'quotations': return json(response,200,{quotations:activeQuotes(),customers:customers.filter(c=>c.is_active)});
  case 'quotation-detail': return quote ? json(response,200,{quotation:quote,items:details.get(quote.id)}) : json(response,404,{error:'Quotation was not found.'});
  case 'quotation-pdf':
    if (!quote) return json(response,404,{error:'Quotation was not found.'});
    response.setHeader('Content-Type','application/pdf');
    return response.end(buildQuotationPdf({quotation:quote,items:details.get(quote.id),settings}));
  case 'quotation-create':
  case 'quotation-update': {
    const customer=customers.find(item=>item.id===body.customerId);
    if (!customer || !body.projectTitle || !body.items?.length) return json(response,400,{error:'Complete the required quotation fields and items.'});
    const items=body.items.map(item=>({description:item.description,quantity:Number(item.quantity),unit_price:Number(item.unitPrice),line_total:Number(item.quantity)*Number(item.unitPrice)}));
    const subtotal=Math.round(items.reduce((sum,item)=>sum+item.line_total,0)*100)/100;
    const amount=Math.round(((subtotal-Math.min(subtotal,Number(body.discountAmount)||0))*(1+(Number(body.taxPercent)||0)/100)+(Number(body.otherCharges)||0))*100)/100;
    const draft=quote || {id:randomUUID(),quotation_number:`NSS-QT-DEMO-${quotations.length+1}`,created_at:new Date().toISOString(),status:'draft'};
    Object.assign(draft,{customer_id:customer.id,customer_snapshot:{...customer},project_title:body.projectTitle,
      quotation_date:body.quotationDate,expiry_date:body.expiryDate,description:body.description,grand_total:amount,subtotal,
      discount_amount:body.discountAmount,tax_percent:body.taxPercent,other_charges:body.otherCharges,terms_and_conditions:body.terms});
    details.set(draft.id,items);
    if (!quote) quotations.unshift(draft);
    return json(response,quote?200:201,{quotation:draft});
  }
  case 'quotation-send':
    if (!quote || !body.confirmed) return json(response,400,{error:'Review and confirm the recipient.'});
    Object.assign(quote,{sent_to:body.recipientEmail,sent_at:new Date().toISOString(),status:'sent'});
    return json(response,200,{delivered:true,quotation:quote});
  case 'document-status':
    if (!quote || quote.status!=='sent') return json(response,409,{error:'This status change is unavailable.'});
    quote.status=body.status;
    return json(response,200,{document:quote});
  case 'record-archive':
    if (role!=='admin') return json(response,403,{error:'Administrator access is required.'});
    if (!quote) return json(response,404,{error:'Quotation was not found.'});
    quote.archived_at=new Date().toISOString();
    return json(response,200,{ok:true});
  case 'customers': return json(response,200,{customers});
  case 'customer-create': {
    if (!body.name || !body.phone) return json(response,400,{error:'Enter a customer name and phone number.'});
    const customer={id:randomUUID(),name:body.name,contact_person:body.contactPerson || '',phone:body.phone,email:body.email || '',
      customer_type:body.customerType,is_active:body.isActive};
    customers.push(customer);
    return json(response,201,{customer});
  }
  case 'requests': return json(response,200,{requests:[]});
  case 'invoices': return json(response,200,{invoices:[],customers,acceptedQuotations:activeQuotes().filter(q=>q.status==='accepted'),sentQuotations:[],cashAccounts:[],settings});
  case 'payments': return json(response,200,{payments:[]});
  case 'receipts': return json(response,200,{receipts:[]});
  case 'finance-overview': return json(response,200,{accounts:[],suppliers:[],workers:[],projects:[],costs:[],outgoingPayments:[],invoices:[],customerPayments:[],summary:{},role});
  case 'settings': return json(response,200,{settings});
  case 'users': return json(response,200,{users:[]});
  case 'audit': return json(response,200,{logs:[]});
  default: return json(response,404,{error:'That operation is unavailable in this local preview.'});
  }
}

const server = await createServer({
  root:resolve(root),
  server:{host:'127.0.0.1',port:Number(port),strictPort:true},
  plugins:[{name:'staff-portal-review',configureServer(server) {
    server.middlewares.use((request,response,next)=>{
      const url=new URL(request.url,'http://localhost');
      if (url.pathname==='/api/admin-auth') {
        void api(request,response,url).catch(()=>json(response,500,{error:'The local preview could not complete the request.'}));
      } else if (url.pathname.startsWith('/api/')) {
        json(response,404,{error:'Production API requests are disabled in this local preview.'});
      } else {
        if (url.pathname==='/admin') request.url=`/admin.html${url.search}`;
        next();
      }
    });
  }}]
});
await server.listen();
console.log(`Local staff portal preview with fictional records at http://127.0.0.1:${port}/admin`);
