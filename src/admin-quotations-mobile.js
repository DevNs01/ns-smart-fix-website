import { icon } from './admin-icons.js';
import { escapePortalText as esc, isPortalPhone, openPortalDialog, phoneViewport } from './admin-mobile.js';

const statuses = {
  draft:'Draft', sent:'Sent', accepted:'Accepted', rejected:'Rejected',
  expired:'Expired', converted_to_invoice:'Invoiced', cancelled:'Cancelled'
};
const shortcuts = { all:'All', attention:'Needs action', accepted:'Accepted' };
const money = value => `RM ${Number(value || 0).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const date = value => value && !Number.isNaN(Date.parse(value))
  ? new Date(value).toLocaleDateString('en-MY',{day:'numeric',month:'short',year:'numeric'}) : '';
const localDay = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur'});
const title = quote => quote.customer_snapshot?.name || 'Unnamed customer';
const initials = name => name.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase();
const chip = status => `<span class="phone-quote-status" data-status="${esc(status)}">${esc(statuses[status] || status || 'Unknown')}</span>`;
const statusOptions = Object.entries(statuses).map(([key,label])=>`<option value="${key}">${label}</option>`).join('');

function expiresSoon(quote) {
  if (quote.status !== 'sent' || !/^\d{4}-\d{2}-\d{2}$/.test(quote.expiry_date || '')) return false;
  const days = (Date.parse(quote.expiry_date) - Date.parse(localDay.format(new Date()))) / 86400000;
  return days >= 0 && days <= 7;
}

const needsAction = quote => quote.status === 'draft' || expiresSoon(quote);
const listDate = quote => expiresSoon(quote) ? `Expires ${date(quote.expiry_date)}` : date(quote.quotation_date);
const quoteRow = quote => `<button class="phone-quote-row" type="button" data-review-id="${esc(quote.id)}" aria-label="Review ${esc(quote.quotation_number)} for ${esc(title(quote))}, ${esc(statuses[quote.status] || quote.status)}, ${money(quote.grand_total)}">
  <span class="phone-initials" aria-hidden="true">${esc(initials(title(quote)))}</span>
  <span class="phone-quote-copy"><strong>${esc(title(quote))}</strong>
    ${quote.project_title ? `<span>${esc(quote.project_title)}</span>` : ''}
    <small>${[esc(quote.quotation_number), listDate(quote)].filter(Boolean).join(' · ')}</small>
  </span>
  <span class="phone-quote-amount"><strong>${money(quote.grand_total)}</strong>${chip(quote.status)}</span>
</button>`;

export const mobileQuotationHeading = count => `<header class="phone-only phone-quote-heading">
  <h1>Quotations <span aria-label="${count} quotations">${count}</span></h1>
  <button class="phone-button phone-accent" type="button" data-phone-new aria-label="New quotation">${icon('plus')}New</button>
</header>`;

export const mobileQuotationList = `<section class="phone-only phone-quotation-list" aria-label="Quotations">
  <div class="phone-quote-filters" aria-label="Quick quotation filters"></div>
  <div class="phone-expiry"></div>
  <p class="visually-hidden" data-phone-result role="status"></p>
  <div class="phone-quote-rows"></div>
  <p class="form-error" data-phone-list-message role="alert" hidden></p>
</section>
<dialog class="phone-only phone-sheet phone-review" aria-labelledby="phone-review-title">
  <div class="phone-sheet-heading">
    <h2 id="phone-review-title" tabindex="-1"></h2>
    <button class="phone-icon-button" type="button" data-review-close aria-label="Close quotation review">${icon('close')}</button>
  </div>
  <div class="phone-review-content"></div>
  <footer class="phone-review-actions"></footer>
</dialog>`;

export function wireMobileQuotations(scope, data, { api, role, openDraft, openDelivery, refresh, remaining }) {
  const media = phoneViewport();
  const list = scope.querySelector('.phone-quotation-list');
  const sheet = scope.querySelector('.phone-review');
  const input = scope.querySelector('.module-search input');
  const tool = scope.querySelector('.module-list-tools');
  const originalPlaceholder = input.placeholder;
  const options = `<option value="all">All statuses</option>${statusOptions}<option value="expiring">Expiring soon</option>`;
  tool.insertAdjacentHTML('beforeend', `<label class="phone-only phone-quote-filter-button">
    ${icon('filter')}<select aria-label="Filter quotations by status">${options}</select></label>`);
  const filterInput = tool.querySelector('select');
  const chips = list.querySelector('.phone-quote-filters');
  const rows = list.querySelector('.phone-quote-rows');
  const expiry = list.querySelector('.phone-expiry');
  const message = list.querySelector('[data-phone-list-message]');
  const { quotations } = data;
  let filter = 'all';
  let overlay;
  const detailRequest = new Map();
  let reviewId;
  let cooldown;

  function draw() {
    if (!media.matches) return;
    const query = input.value.trim().toLowerCase();
    const filtered = quotations.filter(quote => {
      const matchesFilter = filter === 'all' || (filter === 'attention' && needsAction(quote))
        || (filter === 'expiring' && expiresSoon(quote)) || filter === quote.status;
      return matchesFilter && (!query || [title(quote), quote.quotation_number, quote.project_title,
        quote.customer_snapshot?.email, statuses[quote.status]].some(value=>String(value || '').toLowerCase().includes(query)));
    });
    const counts = { all:quotations.length, attention:quotations.filter(needsAction).length, accepted:quotations.filter(q=>q.status==='accepted').length };
    const soon = quotations.filter(expiresSoon).length;
    const quickFilters = Object.entries(shortcuts);
    if (!Object.hasOwn(shortcuts,filter)) {
      quickFilters.push([filter, statuses[filter] || 'Expiring soon']);
      counts[filter] = filter === 'expiring' ? soon : quotations.filter(q=>q.status===filter).length;
    }
    const filterButtons = quickFilters.map(([key, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.quoteFilter = key;
      button.setAttribute('aria-pressed', String(filter === key));
      button.textContent = `${label} `;

      const count = document.createElement('span');
      count.textContent = String(counts[key]);
      button.append(count);
      return button;
    });
    chips.replaceChildren(...filterButtons);
    expiry.innerHTML = !query && filter === 'all' && soon ? `<button class="phone-expiry-button" type="button" data-quote-filter="expiring">
      ${icon('clock')}<span>${soon} quotation${soon===1?' expires':'s expire'} in the next 7 days</span>${icon('chevronRight')}</button>` : '';
    list.querySelector('[data-phone-result]').textContent = `${filtered.length} matching quotations`;
    if (!filtered.length) {
      rows.innerHTML = `<div class="phone-empty">${quotations.length ? 'No matching quotations.' : 'No quotations yet.'}</div>`;
    } else if (!query && filter === 'all') {
      const attention = filtered.filter(needsAction);
      const recent = filtered.filter(q=>!needsAction(q));
      rows.innerHTML = `${attention.length ? `<h2>Needs attention</h2>${attention.map(quoteRow).join('')}` : ''}${recent.length ? `<h2>Recent</h2>${recent.map(quoteRow).join('')}` : ''}`;
    } else rows.innerHTML = filtered.map(quoteRow).join('');
  }

  function detailFor(id) {
    if (!detailRequest.has(id)) detailRequest.set(id, api(`quotation-detail&id=${encodeURIComponent(id)}`).catch(error=>{
      detailRequest.delete(id);
      throw error;
    }));
    return detailRequest.get(id);
  }

  function showReview(quote, opener) {
    reviewId = quote.id;
    opener.focus({preventScroll:true});
    sheet.querySelector('h2').innerHTML = `${esc(quote.quotation_number)} ${chip(quote.status)}`;
    const container = sheet.querySelector('.phone-review-content');
    const actions = sheet.querySelector('.phone-review-actions');
    const canEdit = quote.status === 'draft' && !quote.sent_at;
    const canSend = canEdit || (quote.status === 'sent' && Boolean(quote.sent_at));
    const canSetStatus = quote.status === 'sent';
    container.innerHTML = `<div class="phone-review-summary"><h3>${esc(title(quote))}</h3>
      <p>${esc(quote.project_title)}</p><strong>${money(quote.grand_total)}</strong>
      ${quote.expiry_date ? `<p>Expires ${date(quote.expiry_date)}</p>` : ''}</div>
      ${quote.created_at || quote.sent_at ? `<ul class="phone-review-history">
        ${quote.created_at ? `<li>Created · ${date(quote.created_at)}</li>` : ''}
        ${quote.sent_at ? `<li>Last sent · ${date(quote.sent_at)}</li>` : ''}</ul>` : ''}
      <div data-review-lines role="status">Loading quotation items…</div>`;
    const overflow = canEdit || canSetStatus || role === 'admin';
    actions.innerHTML = `<a class="phone-button phone-pdf" href="/api/admin-auth?action=quotation-pdf&id=${encodeURIComponent(quote.id)}" target="_blank" rel="noopener">${icon('pdf')}View PDF</a>
      ${canSend ? `<button class="phone-button phone-accent" type="button" data-review-delivery>${icon('send')}${canEdit ? 'Approve & send' : 'Follow up'}</button>` : ''}
      ${overflow ? `<details class="phone-review-overflow"><summary class="phone-icon-button" aria-label="More quotation actions">${icon('more')}</summary><div>
        ${canEdit ? '<button type="button" data-review-edit>Edit draft</button>' : ''}
        ${canSetStatus ? `<label>Update status<select data-review-status><option value="">Select status</option>${['accepted','rejected','expired','cancelled'].map(status=>`<option value="${status}">${statuses[status]}</option>`).join('')}</select></label>` : ''}
        ${role === 'admin' ? '<button type="button" class="phone-danger" data-review-archive>Delete quotation</button>' : ''}
      </div></details>` : ''}`;
    function updateDelivery() {
      const button = actions.querySelector('[data-review-delivery]');
      if (!button || !sheet.open) return;
      const delay = quote.sent_at ? remaining(quote.sent_at) : 0;
      button.disabled = delay > 0;
      button.querySelector('svg').nextSibling.textContent = delay > 0 ? `Follow up in ${delay}s` : canEdit ? 'Approve & send' : 'Follow up';
      if (delay > 0) cooldown = setTimeout(updateDelivery,1000);
    }
    overlay = openPortalDialog(sheet);
    sheet.querySelector('h2').focus({preventScroll:true});
    sheet.addEventListener('close',()=>{clearTimeout(cooldown); reviewId=undefined;},{once:true});
    updateDelivery();
    sheet.querySelector('[data-review-close]').onclick = () => overlay.close();
    const output = container.querySelector('[data-review-lines]');
    async function load() {
      output.textContent = 'Loading quotation items…';
      try {
        const detail = await detailFor(quote.id);
        if (!sheet.open || reviewId !== quote.id || !output.isConnected) return;
        output.innerHTML = `<section class="phone-line-summary" aria-label="Quotation items">
          ${detail.quotation?.description ? `<p>${esc(detail.quotation.description)}</p>` : ''}
          ${detail.items.length ? detail.items.map(item=>`<div><span>${esc(item.description)}<small>Qty ${esc(item.quantity)}</small></span><span>${money(item.line_total ?? Number(item.quantity)*Number(item.unit_price))}</span></div>`).join('') : '<p>No items recorded.</p>'}
          <div class="phone-line-total"><strong>Total</strong><strong>${money(detail.quotation?.grand_total ?? quote.grand_total)}</strong></div></section>`;
      } catch (error) {
        if (!output.isConnected) return;
        output.innerHTML = `<p role="alert">${esc(error.message)}</p><button type="button" class="phone-button" data-review-retry>Try again</button>`;
        output.querySelector('button').onclick = load;
      }
    }
    void load();
    const delivery = actions.querySelector('[data-review-delivery]');
    if (delivery) delivery.onclick = () => overlay.close(() => openDelivery(quote));
    const edit = actions.querySelector('[data-review-edit]');
    if (edit) edit.onclick = async () => {
      edit.disabled = true;
      try {
        const detail = await detailFor(quote.id);
        if (sheet.open && reviewId === quote.id) overlay.close(() => openDraft(detail));
      } catch (error) { output.textContent = error.message; }
      finally { edit.disabled = false; }
    };
    const archive = actions.querySelector('[data-review-archive]');
    if (archive) archive.onclick = () => overlay.close(()=>scope.querySelector(`[data-quotation-row="${CSS.escape(quote.id)}"] .archive-record`)?.click());
    const status = actions.querySelector('[data-review-status]');
    if (status) status.onchange = async () => {
      if (!status.value) return;
      status.disabled = true;
      try {
        await api('document-status',{method:'POST',body:JSON.stringify({id:quote.id,kind:'quotation',status:status.value})});
        if (sheet.open && reviewId === quote.id) overlay.close(refresh);
      } catch(error) { output.textContent = error.message; status.value=''; }
      finally { status.disabled = false; }
    };
  }

  function setFilter(value) {
    filter = value;
    filterInput.value = filter === 'attention' ? 'all' : filter;
    draw();
  }

  list.addEventListener('click',event=>{
    const filterButton = event.target.closest('[data-quote-filter]');
    if (filterButton) {
      const next = filterButton.dataset.quoteFilter;
      setFilter(next);
      chips.querySelector(`[data-quote-filter="${next}"]`)?.focus({preventScroll:true});
      return;
    }
    const row = event.target.closest('[data-review-id]');
    const quote = row && quotations.find(entry=>entry.id===row.dataset.reviewId);
    if (quote) showReview(quote,row);
  });
  input.addEventListener('input',draw);
  filterInput.addEventListener('change',()=>setFilter(filterInput.value));
  scope.querySelector('[data-phone-new]').onclick = () => scope.querySelector('#new-quotation').click();
  const syncViewport = () => {
    if (!list.isConnected) { media.removeEventListener('change',syncViewport); return; }
    input.placeholder = media.matches ? 'Search client or quote' : originalPlaceholder;
    if (!media.matches && sheet.open) overlay.close();
    draw();
  };
  media.addEventListener('change',syncViewport);
  syncViewport();
  return text => { message.textContent=text; message.hidden=!text; };
}

const steps = ['Customer','Items','Review'];
const stepNames = ['customer','items','review'];
const quotationItemLimit = 50;

function quoteEstimate(form) {
  const number = value => Number(value || 0);
  const rounded = value => Math.round(value * 100) / 100;
  const items = [...form.querySelectorAll('.line-editor')].map(row => ({
    title:row.querySelector('[name=lineDescription]').value,
    amount:number(row.querySelector('[name=lineQuantity]').value) * number(row.querySelector('[name=linePrice]').value)
  }));
  const subtotal = rounded(items.reduce((sum,item)=>sum+item.amount,0));
  const discount = Math.max(0,Math.min(subtotal,number(form.elements.discountAmount.value)));
  const tax = Math.max(0,Math.min(100,number(form.elements.taxPercent.value)));
  const other = Math.max(0,number(form.elements.otherCharges.value));
  return { items, total:rounded((subtotal-discount)*(1+tax/100)+other) };
}

export function wireMobileQuotationForm(dialog, form, customers, { addCustomer }) {
  const media = phoneViewport();
  const project = form.querySelector('.form-grid');
  const customerSelect = form.elements.customerId;
  const originalSave = form.querySelector('[type=submit]');
  project.dataset.quoteStage = 'items';
  customerSelect.closest('label').dataset.quoteCustomerField = '';
  form.querySelector('fieldset').dataset.quoteStage = 'items';
  form.querySelector('.form-grid.three').dataset.quoteStage = 'review';
  form.elements.terms.closest('label').dataset.quoteStage = 'review';
  originalSave.dataset.quoteDesktopSubmit = '';
  dialog.insertAdjacentHTML('afterbegin', `<div class="phone-only phone-wizard-top">
    <div class="phone-wizard-heading">
      <button class="phone-icon-button" type="button" data-wizard-back aria-label="Back">${icon('chevronLeft')}</button>
      <h2 data-wizard-title>New quotation</h2>
      <button type="button" data-wizard-save>Save draft</button>
    </div>
    <ol class="phone-wizard-steps" aria-label="Quotation progress">
      ${steps.map((name,index)=>`<li><span>${index+1}</span>${name}</li>`).join('')}
    </ol>
  </div>`);
  project.insertAdjacentHTML('beforebegin', `<section class="phone-only phone-wizard-pane" data-quote-stage="customer" aria-label="Choose customer">
    <h3 tabindex="-1">Who is it for?</h3><p>Choose a customer to get started.</p>
    <label class="phone-customer-search">${icon('search')}<span class="visually-hidden">Search customers</span><input type="search" placeholder="Search customers" autocomplete="off"></label>
    <h4>Customers</h4><div class="phone-customer-options" aria-label="Customers"></div>
    <button class="phone-button phone-customer-add" type="button" data-wizard-customer-add>${icon('plus')}Add new customer</button>
    <div class="phone-selected-customer" hidden></div>
  </section>
  <section class="phone-only phone-wizard-pane" data-quote-stage="items" aria-label="Quotation details">
    <h3 tabindex="-1">What are you quoting?</h3><p>Add the project details and line items.</p>
  </section>
  <section class="phone-only phone-wizard-pane" data-quote-stage="review" aria-label="Review quotation">
    <h3 tabindex="-1">Review your quotation</h3><p>Check the customer, items and totals before saving.</p>
    <div class="phone-wizard-summary"></div>
  </section>`);
  form.insertAdjacentHTML('afterend', `<footer class="phone-only phone-wizard-footer">
    <p data-wizard-status aria-live="polite"></p>
    <button class="phone-button phone-accent" type="button" data-wizard-next></button>
  </footer>`);
  const search = form.querySelector('.phone-customer-search input');
  const choices = form.querySelector('.phone-customer-options');
  const selected = form.querySelector('.phone-selected-customer');
  const message = form.querySelector('[role=alert]');
  const next = dialog.querySelector('[data-wizard-next]');
  const save = dialog.querySelector('[data-wizard-save]');
  let overlay;
  let step = 0;
  let original;
  let busy = false;
  let succeeded = false;
  let saved = false;

  const signature = () => JSON.stringify([...new FormData(form)]);
  const dirty = () => !succeeded && signature() !== original;
  const canClose = () => !isPortalPhone() || (!busy && (!dirty() || window.confirm('Discard unsaved quotation changes?')));
  const beforeUnload = event => {
    if (dialog.isConnected && dialog.open && isPortalPhone() && dirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  const resize = () => {
    if (!dialog.isConnected || !dialog.open || !media.matches || !window.visualViewport) return;
    const { height, offsetTop } = window.visualViewport;
    dialog.style.setProperty('--phone-wizard-height', `${Math.floor(height)}px`);
    dialog.style.setProperty('--phone-wizard-top', `${Math.floor(offsetTop)}px`);
  };
  function drawCustomers() {
    const query = search.value.trim().toLowerCase();
    const current = customers.find(customer=>customer.id===customerSelect.value);
    const matches = customers.filter(customer=>[customer.name,customer.phone,customer.email,customer.contact_person]
      .some(value=>String(value || '').toLowerCase().includes(query)));
    choices.innerHTML = matches.map(customer=>`<button class="phone-customer-choice" type="button" data-customer-select="${esc(customer.id)}"
      aria-pressed="${customer.id===current?.id}">
      <span class="phone-initials" aria-hidden="true">${esc(initials(customer.name))}</span>
      <span><strong>${esc(customer.name)}</strong><small>${esc(customer.contact_person || customer.phone || customer.email)}</small></span>
      <span class="phone-customer-marker" aria-hidden="true">${customer.id===current?.id?icon('check'):''}</span>
    </button>`).join('') || '<p class="phone-empty">No matching customers.</p>';
    selected.hidden = !current;
    selected.innerHTML = current ? `<span>Selected customer</span><strong>${esc(current.name)}</strong>
      ${current.email || current.phone ? `<small>${esc(current.email || current.phone)}</small>` : ''}` : '';
  }
  function drawReview() {
    const customer = customers.find(entry=>entry.id===customerSelect.value);
    const estimate = quoteEstimate(form);
    form.querySelector('.phone-wizard-summary').innerHTML = `<section class="phone-line-summary" aria-label="Draft summary">
      <strong>${esc(customer?.name || '')}</strong><p>${esc(form.elements.projectTitle.value)}</p>
      ${estimate.items.map(item=>`<div><span>${esc(item.title)}</span><span>${money(item.amount)}</span></div>`).join('')}
      <div class="phone-line-total"><strong>Estimated total</strong><strong>${money(estimate.total)}</strong></div>
    </section>`;
  }
  function displayStatus() {
    dialog.querySelector('[data-wizard-status]').textContent = busy ? 'Saving…' : saved ? 'Draft saved' : '';
    next.disabled = busy || saved;
    save.disabled = busy || saved;
  }
  function showStep(index, focus = true) {
    step = index;
    dialog.dataset.phoneStep = stepNames[step];
    dialog.querySelectorAll('.phone-wizard-steps li').forEach((item,i)=>{
      if (i===step) item.setAttribute('aria-current','step');
      else item.removeAttribute('aria-current');
    });
    const label = step === 2 ? 'Save draft' : `Continue to ${steps[step+1].toLowerCase()}`;
    next.innerHTML = `${label} ${icon(step === 2 ? 'save' : 'arrowRight')}`;
    if (isPortalPhone()) {
      if (step===0) drawCustomers();
      if (step===2) drawReview();
      form.scrollTop = 0;
      if (focus) form.querySelector(`.phone-wizard-pane[data-quote-stage="${stepNames[step]}"] h3`).focus({preventScroll:true});
    }
  }
  function validate(index) {
    if (index===0) {
      if (customerSelect.value) return true;
      showStep(0);
      message.textContent = 'Choose a customer to continue.';
      message.hidden = false;
      search.focus();
      return false;
    }
    const dateField = form.elements.expiryDate;
    if (index===1 && form.querySelectorAll('.line-editor').length > quotationItemLimit) {
      showStep(1);
      message.textContent = `A quotation can have up to ${quotationItemLimit} items.`;
      message.hidden = false;
      message.scrollIntoView({block:'nearest'});
      return false;
    }
    dateField.setCustomValidity(dateField.value && dateField.value < form.elements.quotationDate.value
      ? 'Expiry must be on or after the quotation date.' : '');
    const fields = [...form.querySelectorAll(`[data-quote-stage="${stepNames[index]}"] input, [data-quote-stage="${stepNames[index]}"] textarea`)];
    const invalid = fields.find(field=>!field.validity.valid);
    if (!invalid) return true;
    showStep(index);
    invalid.reportValidity();
    return false;
  }
  function submit() {
    message.hidden = true;
    if (busy || saved || ![0,1,2].every(validate)) return;
    form.requestSubmit(originalSave);
  }
  function proceed() {
    message.hidden = true;
    if (step === 2) submit();
    else if (validate(step)) showStep(step+1);
  }
  choices.addEventListener('click',event=>{
    const clicked = event.target.closest('[data-customer-select]');
    if (!clicked) return;
    customerSelect.value = clicked.dataset.customerSelect;
    message.hidden = true;
    drawCustomers();
    choices.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  });
  search.addEventListener('input',drawCustomers);
  form.querySelector('[data-wizard-customer-add]').onclick = () => addCustomer(customer => {
    if (!form.isConnected || !dialog.open) return;
    customers.push(customer);
    customerSelect.add(new Option(`${customer.name} · ${customer.phone || ''}`,customer.id,true,true));
    search.value = '';
    drawCustomers();
  });
  form.addEventListener('input',event=>{
    if (event.target===form.elements.expiryDate || event.target===form.elements.quotationDate) form.elements.expiryDate.setCustomValidity('');
    if (isPortalPhone() && dialog.open && step===2) drawReview();
  });
  form.addEventListener('keydown',event=>{
    if (isPortalPhone() && event.key==='Enter' && event.target.matches('input:not([type=checkbox])')) {
      event.preventDefault();
      proceed();
    }
  });
  next.onclick = proceed;
  save.onclick = submit;
  dialog.querySelector('[data-wizard-back]').onclick = () => {
    if (busy) return;
    if (step > 0) { message.hidden=true; showStep(step-1); }
    else overlay.close();
  };
  dialog.addEventListener('close',()=>{
    window.removeEventListener('beforeunload',beforeUnload);
    window.visualViewport?.removeEventListener('resize',resize);
    window.visualViewport?.removeEventListener('scroll',resize);
    delete dialog.dataset.phoneWizard;
    form.elements.expiryDate.setCustomValidity('');
  });
  const syncViewport = () => {
    if (!dialog.isConnected) { media.removeEventListener('change',syncViewport); return; }
    if (!dialog.open) return;
    if (media.matches) {
      dialog.setAttribute('aria-labelledby','phone-wizard-title');
      resize();
      showStep(step);
    } else dialog.removeAttribute('aria-labelledby');
  };
  media.addEventListener('change',syncViewport);

  return {
    open(heading) {
      original = signature();
      busy = succeeded = saved = false;
      const phone = media.matches;
      if (phone) message.hidden = true;
      dialog.dataset.phoneWizard = '';
      dialog.querySelector('[data-wizard-title]').textContent = heading;
      dialog.querySelector('[data-wizard-title]').id = 'phone-wizard-title';
      if (phone) dialog.setAttribute('aria-labelledby','phone-wizard-title');
      else dialog.removeAttribute('aria-labelledby');
      search.value = '';
      displayStatus();
      showStep(0,false);
      overlay = openPortalDialog(dialog,{canClose});
      resize();
      window.addEventListener('beforeunload',beforeUnload);
      window.visualViewport?.addEventListener('resize',resize);
      window.visualViewport?.addEventListener('scroll',resize);
      if (phone) form.querySelector('[data-quote-stage="customer"] h3').focus({preventScroll:true});
    },
    saving() { busy = true; displayStatus(); },
    saved() { busy = false; saved = succeeded = true; displayStatus(); },
    failed() {
      busy = false;
      displayStatus();
      if (isPortalPhone() && dialog.open) message.scrollIntoView({block:'nearest'});
    },
    closeAfterSave(onClose) {
      if (overlay && dialog.open) overlay.close(onClose);
      else onClose();
    }
  };
}
