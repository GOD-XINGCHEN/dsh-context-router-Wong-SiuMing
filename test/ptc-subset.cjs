// Rebuild a finite, data-only subset. Never forward the raw model program.
module.exports=function rebuild(code,acorn) {
 if(typeof code!=="string"||code.length>7000)throw Error("size")
 const vars=new Map(), mutable=new Set()
 const lit=x=>JSON.stringify(x)
 const key=n=>n.type==="Identifier"?n.name:n.type==="Literal"?String(n.value):""
 function emit(n){
  switch(n.type){
   case 'Identifier':if(vars.has(n.name))return vars.get(n.name);break
   case 'Literal':if(!n.regex&&!n.bigint)return lit(n.value);break
   case 'ArrayExpression':return "["+n.elements.map(emit).join(",")+"]"
   case 'ObjectExpression':return "{"+n.properties.map(p=>{
    if(p.type!=="Property"||p.computed||p.method||p.kind!=="init"||!key(p.key)||key(p.key)==="__proto__")throw Error("key")
    return lit(key(p.key))+":"+emit(p.value)
   }).join(",")+"}"
   case 'TemplateLiteral':return "("+n.quasis.map((p,i)=>lit(p.value.cooked)+(n.expressions[i]?" + String("+emit(n.expressions[i])+")":"")).join(" + ")+")"
   case 'AwaitExpression':return "(await "+emit(n.argument)+")"
   case 'AssignmentExpression':{
    if(n.operator==="=" && n.left.type==="Identifier" && mutable.has(n.left.name))
     return "("+emit(n.left)+"="+emit(n.right)+")"
    break
   }
   case 'BinaryExpression':if(["-","*","/","%","in"].includes(n.operator))return "("+emit(n.left)+" "+n.operator+" "+emit(n.right)+")";if(["===","!==","==","!=","<",">","<=",">="].includes(n.operator))return "("+emit(n.left)+n.operator+emit(n.right)+")";if(n.operator==='+')return "("+emit(n.left)+"+"+emit(n.right)+")";break
   case 'UnaryExpression':if(["!","typeof"].includes(n.operator))return "("+n.operator+" "+emit(n.argument)+")";if(n.operator==='-'&&n.argument.type==='Literal')return "(-"+emit(n.argument)+")";break
   case 'ChainExpression':return emit(n.expression)
   case 'MemberExpression':{
    const k=key(n.property)
    if((!n.computed||n.property.type==='Literal')&&/^(?:length|message|name|text|content|data|result|results|files|items|value|status|reason|error|output|filename|path|\d+)$/.test(k))return "("+emit(n.object)+")"+(n.optional?"?.":"")+"["+lit(k)+"]"
    break
   }
   case 'LogicalExpression':return "("+emit(n.left)+n.operator+emit(n.right)+")"
   case 'ConditionalExpression':return "("+emit(n.test)+"?"+emit(n.consequent)+":"+emit(n.alternate)+")"
   case 'CallExpression':{
    const cal=n.callee
    if(cal.type==="Identifier"&&["inspect","String","Number"].includes(cal.name))return cal.name+"("+n.arguments.map(emit).join(",")+")"
    if(cal.type==="MemberExpression"&&(!cal.computed||cal.property.type==='Literal')){
     let obj=cal.object.type==='Identifier'?cal.object.name:'',fn=key(cal.property)
     if(obj==='tools'&&/^[a-zA-Z0-9_.-]+$/.test(fn)&&!Object.hasOwn(Object.prototype,fn)&&n.arguments.length===1)return "tools["+lit(fn)+"]("+emit(n.arguments[0])+")"
     if(obj==='JSON'&&fn==='stringify'&&n.arguments.length<=3)return "JSON.stringify("+n.arguments.map(emit).join(',')+")"
     if(obj==='Promise'&&fn==='all'&&n.arguments.length===1)return "Promise.all("+emit(n.arguments[0])+")"
     if(obj==='Math' && ['round','abs','floor','ceil'].includes(fn) && n.arguments.length===1)return "Math."+fn+"("+emit(n.arguments[0])+")"
     if(obj==='Promise' && fn==='allSettled' && n.arguments.length===1)return "Promise.allSettled("+emit(n.arguments[0])+")"
     if(obj==='Array' && fn==='isArray' && n.arguments.length===1)return "Array.isArray("+emit(n.arguments[0])+")"
     if(obj==='Object' && fn==='keys' && n.arguments.length===1)return "Object.keys("+emit(n.arguments[0])+")"
     if(obj==='JSON' && fn==='parse' && n.arguments.length===1)return "JSON.parse("+emit(n.arguments[0])+")"
     if(["includes","indexOf","startsWith","endsWith","toLowerCase","toUpperCase","slice","substring","trim","toFixed"].includes(fn)&&n.arguments.length<=2)return "("+emit(cal.object)+")."+fn+"("+n.arguments.map(emit).join(",")+")"
     if(fn==='join'&&n.arguments.length<=1)return "("+emit(cal.object)+").join("+n.arguments.map(emit).join(",")+")"
    }break
   }
  }
  throw Error("unsupported-"+n.type)
 }
 const parse=x=>acorn.parse(x,{ecmaVersion:"latest",allowAwaitOutsideFunction:true})
 let ast
 try{ast=parse(code)}
 catch{ast=parse(require("node:module").stripTypeScriptTypes(code,{mode:"strip"}))}
 const {body}=ast
 if(body.length>15)throw Error("size")
 function line(st){
  if(st.type==="BlockStatement")return "{"+st.body.map(line).join("\n")+"}"
  if(st.type==="TryStatement"&&st.handler&&!st.finalizer){
    const body=line(st.block)
    if(st.handler.param?.type==="Identifier")vars.set(st.handler.param.name,"caught")
    return "try"+body+"catch(caught)"+line(st.handler.body)
  }
  if(st.type==='VariableDeclaration')return st.declarations.map(d=>{
   if(d.id.type==="ObjectPattern"&&d.init){
    const value=emit(d.init)
    const names=d.id.properties.map(x=>{
      const k=key(x.key), v=x.value
      if(x.computed||!/^(name|content|provider|files|path|data|text|output|result)$/.test(k)||v?.type!=="Identifier"||vars.has(v.name)||["inspect","tools","JSON","String","Number","Promise","Array","Object","Math"].includes(v.name))throw Error("pattern")
      const name="v"+vars.size;vars.set(v.name,name);return k+":"+name
    })
    return "const {"+names.join(",")+"}="+value+";"
   }
   if(d.id.type==="ArrayPattern"&&d.init){
    const value=emit(d.init)
    const names=d.id.elements.map(x=>{
      if(x?.type!=="Identifier"||vars.has(x.name)||["inspect","tools","JSON","String","Number","Promise","Array","Object","Math"].includes(x.name))throw Error("pattern")
      const name="v"+vars.size;vars.set(x.name,name);return name
    })
    return "const ["+names.join(",")+"]="+value+";"
   }
   if(d.id.type!=="Identifier"||vars.has(d.id.name)||["Array","Object","Math","Promise","JSON","Number","String","inspect","tools"].includes(d.id.name))throw Error("decl")
   const v=d.init?emit(d.init):"undefined", name="v"+vars.size
   vars.set(d.id.name,name)
   if(st.kind!=="const")mutable.add(d.id.name)
   return (st.kind==="const"?"const ":"let ")+name+"="+v+";"
  }).join("\n")
  if(st.type==="IfStatement")return "if("+emit(st.test)+"){"+line(st.consequent)+"}"+(st.alternate?"else{"+line(st.alternate)+"}":"")
  if(st.type==="ThrowStatement")return 'throw new Error("simulated error");'
  if(st.type==="EmptyStatement")return ""
  if(st.type==="ExpressionStatement")return emit(st.expression)+";"
  throw Error("statement-"+st.type)
 }
 return body.map(line).join("\n")
}
