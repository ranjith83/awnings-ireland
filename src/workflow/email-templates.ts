/**
 * Customer email templates, one per workflow stage, offered in the Initial Enquiry
 * correspondence screen. Bodies are plain text (blank line = new paragraph); the
 * signature is added separately by the screen.
 */

export type EmailTemplateKey =
  | 'initial_enquiry'
  | 'quote_follow_up'
  | 'showroom_invite'
  | 'site_visit'
  | 'final_quote'
  | 'invoice'
  | 'general';

export interface EmailTemplateContext {
  /** Customer's first name, used in the greeting. */
  firstName: string;
  /** Full customer name, used in subjects. */
  customerName: string;
  /** Product / model name, or a placeholder. */
  model: string;
}

export interface EmailTemplate {
  key: EmailTemplateKey;
  label: string;
  subject: (c: EmailTemplateContext) => string;
  body: (c: EmailTemplateContext) => string;
}

export const EMAIL_TEMPLATES: EmailTemplate[] = [
  {
    key: 'initial_enquiry',
    label: 'Initial Enquiry – Quote',
    subject: c => `Re: Initial Enquiry – ${c.customerName}`,
    body: c => `Dear ${c.firstName},

Thank you for reaching out to us at Awnings of Ireland.

Please find attached a quote for the ${c.model}. Additionally, I've included some information about the ${c.model} and attached a brochure for your reference.

These awnings are manufactured in Germany. The aluminium powder-coated cassette is designed to withstand rain without any risk of rust.

The awning can endure winds of up to 40 km/h when fully extended. With our self-cleaning fabric, your new awning will require minimal maintenance.

You can choose from a range of RAL colours for the frame, as well as over 250 fabric options. The awning also features an integrated drainage system to keep you dry and shaded underneath.

Please note that all quotations are subject to a site visit. If you're ready to schedule a site survey, feel free to contact me.

Alternatively, we have a showroom located in Sandyford, and I would be happy to assist you with our full range of products if you would like to visit.`
  },
  {
    key: 'quote_follow_up',
    label: 'Quote Follow-up',
    subject: c => `Following up on your ${c.model} quote – Awnings of Ireland`,
    body: c => `Dear ${c.firstName},

I hope you are keeping well. I'm just following up on the quote we sent you recently for the ${c.model}.

If you have any questions about the quote, the product or the options available, I'd be very happy to help.

When you're ready, the next step is a site survey so we can confirm measurements and finalise your quote. Alternatively, you're welcome to visit our showroom in Sandyford to see the products in person.

I look forward to hearing from you.`
  },
  {
    key: 'showroom_invite',
    label: 'Showroom Invitation',
    subject: () => `Invitation to visit our Sandyford showroom – Awnings of Ireland`,
    body: c => `Dear ${c.firstName},

Thank you for your interest in the ${c.model}.

We would love to welcome you to our showroom at Unit 2, 52 Bracken Road, Sandyford, Dublin 18, D18 XF83, where you can see our full range of products, fabrics and frame colours in person.

Please let me know a day and time that suits you and I will make sure someone is available to look after you.`
  },
  {
    key: 'site_visit',
    label: 'Site Visit / Survey',
    subject: () => `Arranging your site survey – Awnings of Ireland`,
    body: c => `Dear ${c.firstName},

Thank you for choosing Awnings of Ireland.

The next step is a site survey, where one of our team will visit to take measurements and assess the wall and fixing points for your ${c.model}. This allows us to confirm your final quote.

Please let me know a few dates and times that suit you, and confirm the site address, and we will get this booked in.`
  },
  {
    key: 'final_quote',
    label: 'Final Quote',
    subject: c => `Your final quote for the ${c.model} – Awnings of Ireland`,
    body: c => `Dear ${c.firstName},

Thank you for your time during the site survey.

Please find attached your final quote for the ${c.model}, based on the measurements and details taken on site.

If you are happy to proceed, simply reply to this email and we will send on the deposit details and arrange a date for installation.

If you have any questions at all, please don't hesitate to get in touch.`
  },
  {
    key: 'invoice',
    label: 'Invoice / Payment',
    subject: () => `Invoice and payment details – Awnings of Ireland`,
    body: c => `Dear ${c.firstName},

Thank you for your order with Awnings of Ireland.

Please find attached your invoice for the ${c.model}. Payment details are included on the invoice.

Once payment has been received we will confirm your order and be in touch regarding the next steps.

If you have any questions, please let me know.`
  },
  {
    key: 'general',
    label: 'General (blank)',
    subject: c => `Awnings of Ireland – ${c.customerName}`,
    body: c => `Dear ${c.firstName},

`
  }
];

export function findEmailTemplate(key: EmailTemplateKey | string | null | undefined): EmailTemplate {
  return EMAIL_TEMPLATES.find(t => t.key === key) ?? EMAIL_TEMPLATES[0];
}

/** Stage flags as returned by the workflow API (enabled + completed per stage). */
export interface WorkflowStageFlags {
  initialEnquiry?: boolean;          initialEnquiryCompleted?: boolean;
  createQuotation?: boolean;         createQuotationCompleted?: boolean;
  inviteShowRoomVisit?: boolean;     inviteShowRoomCompleted?: boolean;
  setupSiteVisit?: boolean;          setupSiteVisitCompleted?: boolean;
  finalQuote?: boolean;              finalQuoteCompleted?: boolean;
  invoiceSent?: boolean;             invoiceSentCompleted?: boolean;
}

/**
 * Template matching the workflow's current stage: the first enabled stage that is
 * not completed yet. Falls back to Initial Enquiry when nothing is known, and to
 * General once every stage is done.
 */
export function defaultTemplateForWorkflow(w: WorkflowStageFlags | null | undefined): EmailTemplateKey {
  if (!w) return 'initial_enquiry';
  const chain: [boolean | undefined, boolean | undefined, EmailTemplateKey][] = [
    [w.initialEnquiry,      w.initialEnquiryCompleted,  'initial_enquiry'],
    [w.createQuotation,     w.createQuotationCompleted, 'initial_enquiry'],
    [w.inviteShowRoomVisit, w.inviteShowRoomCompleted,  'showroom_invite'],
    [w.setupSiteVisit,      w.setupSiteVisitCompleted,  'site_visit'],
    [w.finalQuote,          w.finalQuoteCompleted,      'final_quote'],
    [w.invoiceSent,         w.invoiceSentCompleted,     'invoice'],
  ];
  const enabled = chain.filter(([on]) => on);
  if (!enabled.length) return 'initial_enquiry';
  const current = enabled.find(([, done]) => !done);
  return current ? current[2] : 'general';
}
