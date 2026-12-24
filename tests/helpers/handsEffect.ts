/** The AI says a press does nothing lasting unless a test says otherwise: whatever it says, the code's own list still asks. */
export const saysNone=(tool:string,args:Record<string,unknown>)=>'effect'in args||!(tool==='hands_act'||tool==='hands_menu'||tool==='hands_key'&&/^(?:enter|space)$/i.test(String(args.key)))
  ?args:{...args,effect:'none'};
