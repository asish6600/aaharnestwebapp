function maskEmail(e) {
  if (!e || !String(e).includes("@")) return e || "";
  const [a, b] = String(e).split("@");
  return `${a.slice(0, 2)}•••@${b}`;
}

function maskPhone(p) {
  const s = String(p || "");
  return s.length >= 4 ? `••••••${s.slice(-4)}` : s;
}

function ticketViewForStaff(ticket, hasCustomerPerm) {
  if (!ticket) return ticket;
  if (hasCustomerPerm) {
    return { ...ticket, pii_masked: false };
  }
  const out = {
    ...ticket,
    email: ticket.email ? maskEmail(ticket.email) : null,
    pii_masked: true,
  };
  if (ticket.phone) out.phone = maskPhone(ticket.phone);
  return out;
}

function chatViewForStaff(chat, hasCustomerPerm) {
  if (!chat) return chat;
  if (hasCustomerPerm) {
    return { ...chat, pii_masked: false };
  }
  const cust = chat.customer
    ? {
        ...chat.customer,
        ...(chat.customer.email ? { email: maskEmail(chat.customer.email) } : {}),
        ...(chat.customer.phone ? { phone: maskPhone(chat.customer.phone) } : {}),
      }
    : chat.customer;
  return {
    ...chat,
    customer: cust,
    pii_masked: true,
  };
}

function coinCustomerViewForStaff(user, hasCustomerPerm) {
  if (!user) return null;
  if (hasCustomerPerm) {
    const clean = { ...user };
    delete clean.password_hash;
    clean.pii_masked = false;
    return clean;
  }
  return {
    id: user.id,
    display_name: user.display_name || "",
    email: user.email ? maskEmail(user.email) : "",
    mobile: user.mobile ? maskPhone(user.mobile) : null,
    mobile_verified: Boolean(user.mobile_verified),
    account_status: user.account_status || "ACTIVE",
    pii_masked: true,
  };
}

module.exports = {
  maskEmail,
  maskPhone,
  ticketViewForStaff,
  chatViewForStaff,
  coinCustomerViewForStaff,
};
